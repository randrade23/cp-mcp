/**
 * Client-side protection for CP's API, which refuses every call for 10+ minutes after about 200 calls in a burst.
 *
 * One guard sits in front of every CP API call (CpClient):
 *  - a token bucket (CP_API_MAX_RPS sustained, CP_API_BURST at once) that queues callers instead of rejecting them;
 *  - a cool-down: once CP refuses a call (see isRefusal), every call fails fast with CP_UNAVAILABLE and
 *    `retryAfterSeconds` until the window passes, without touching CP.
 *
 * Logs carry metadata only (status, seconds), never paths, arguments or bodies.
 */

import { AppError } from "./errors.js";

export interface CpGuardOptions {
  /** Sustained calls per second. */
  maxRps: number;
  /** Calls allowed at once before the sustained rate applies. */
  burst: number;
  /** Seconds to stop calling CP after a refusal when CP does not say (no Retry-After). */
  cooldownSeconds: number;
  /** A caller that would wait longer than this for a token fails fast instead. */
  maxQueueWaitMs: number;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  log?: (line: string) => void;
}

export const CP_GUARD_DEFAULTS = { maxRps: 4, burst: 20, cooldownSeconds: 600, maxQueueWaitMs: 20_000 } as const;

function positive(raw: string | undefined, fallback: number): number {
  const n = raw === undefined || raw.trim() === "" ? NaN : Number(raw);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

export function guardOptionsFromEnv(env: NodeJS.ProcessEnv = process.env): CpGuardOptions {
  return {
    maxRps: positive(env.CP_API_MAX_RPS, CP_GUARD_DEFAULTS.maxRps),
    burst: Math.max(1, Math.floor(positive(env.CP_API_BURST, CP_GUARD_DEFAULTS.burst))),
    cooldownSeconds: positive(env.CP_API_COOLDOWN_SECONDS, CP_GUARD_DEFAULTS.cooldownSeconds),
    maxQueueWaitMs: positive(env.CP_API_MAX_QUEUE_WAIT_MS, CP_GUARD_DEFAULTS.maxQueueWaitMs),
  };
}

/** The typed error every tool surfaces while CP is refusing us (or we are over our own limit). */
export function cpUnavailable(retryAfterSeconds: number, reason: "cooldown" | "rate_limited"): AppError {
  const secs = Math.max(1, Math.ceil(retryAfterSeconds));
  return new AppError(
    503,
    "CP_UNAVAILABLE",
    reason === "cooldown"
      ? `CP is not answering right now (it refused our requests). Try again in about ${secs} seconds.`
      : `Too many requests to CP at once. Try again in about ${secs} seconds.`,
    { retryAfterSeconds: secs, reason },
  );
}

/**
 * Whether an HTTP failure means CP is refusing us (quota, throttling, gateway block), as opposed to a business error.
 * Business-rule failures come back as 500 with a `SIV:`/`WS:` code, and 400/404 with a body; those are not refusals.
 * 429 always counts. 403 counts unless the body carries a CP business code (a refusal from the API gateway has none).
 */
export function isRefusal(status: number, cpErrorCode: string | undefined): boolean {
  if (status === 429) return true;
  if (status === 403) return !cpErrorCode;
  return false;
}

/** Seconds from a `Retry-After` header (delta seconds or HTTP date), or undefined. */
export function parseRetryAfter(value: string | null | undefined, nowMs = Date.now()): number | undefined {
  if (!value) return undefined;
  const secs = Number(value);
  if (Number.isFinite(secs) && secs >= 0) return secs;
  const at = Date.parse(value);
  return Number.isNaN(at) ? undefined : Math.max(0, (at - nowMs) / 1000);
}

export class CpGuard {
  private readonly now: () => number;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly log: (line: string) => void;
  /** Tokens as of `stamp`; may go negative when callers are queued (each waiter has reserved a slot). */
  private tokens: number;
  private stamp: number;
  private coolUntil = 0;

  constructor(readonly opts: CpGuardOptions = guardOptionsFromEnv()) {
    this.now = opts.now ?? Date.now;
    this.sleep = opts.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
    this.log = opts.log ?? ((line) => console.warn(line));
    this.tokens = opts.burst;
    this.stamp = this.now();
  }

  /** Seconds left in the cool-down, 0 when CP may be called. */
  cooldownRemaining(): number {
    return Math.max(0, (this.coolUntil - this.now()) / 1000);
  }

  /**
   * Call before every CP request. Throws CP_UNAVAILABLE during a cool-down or when the queue is too long;
   * otherwise resolves once the call may go out.
   */
  async acquire(): Promise<void> {
    const cool = this.cooldownRemaining();
    if (cool > 0) throw cpUnavailable(cool, "cooldown");

    const t = this.now();
    this.tokens = Math.min(this.opts.burst, this.tokens + ((t - this.stamp) / 1000) * this.opts.maxRps);
    this.stamp = t;
    const waitMs = this.tokens >= 1 ? 0 : ((1 - this.tokens) / this.opts.maxRps) * 1000;
    if (waitMs > this.opts.maxQueueWaitMs) throw cpUnavailable(waitMs / 1000, "rate_limited");
    this.tokens -= 1;
    if (waitMs > 0) {
      await this.sleep(waitMs);
      // A refusal may have arrived while we queued: do not send more calls into it.
      const after = this.cooldownRemaining();
      if (after > 0) throw cpUnavailable(after, "cooldown");
    }
  }

  /** CP refused a call: stop calling it for `retryAfterSeconds` (or the default cool-down). Returns the typed error to throw. */
  trip(status: number, retryAfterSeconds?: number): AppError {
    const secs = retryAfterSeconds && retryAfterSeconds > 0 ? retryAfterSeconds : this.opts.cooldownSeconds;
    const until = this.now() + secs * 1000;
    if (until > this.coolUntil) {
      this.coolUntil = until;
      this.log(`[cp-guard] CP refused a call (status ${status}); cooling down for ${Math.ceil(secs)}s`);
    }
    return cpUnavailable(this.cooldownRemaining(), "cooldown");
  }
}
