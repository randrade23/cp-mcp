import { describe, expect, it, vi } from "vitest";
import { createApp } from "../src/app.js";
import { CpClient } from "../src/cp/client.js";
import { AppError } from "../src/lib/errors.js";
import { CP_GUARD_DEFAULTS, CpGuard, guardOptionsFromEnv, isRefusal, parseRetryAfter } from "../src/lib/cp-guard.js";
import { TEST_CONFIG } from "./test-config.js";

function clock() {
  let t = 1_000_000;
  const slept: number[] = [];
  return {
    now: () => t,
    advance: (ms: number) => void (t += ms),
    slept,
    sleep: async (ms: number) => {
      slept.push(ms);
      t += ms;
    },
  };
}

const guard = (c: ReturnType<typeof clock>, o: Partial<ConstructorParameters<typeof CpGuard>[0]> = {}) =>
  new CpGuard({ maxRps: 2, burst: 3, cooldownSeconds: 600, maxQueueWaitMs: 5000, now: c.now, sleep: c.sleep, log: () => {}, ...o });

describe("CpGuard rate limit", () => {
  it("lets a burst through without waiting, then spaces calls at the sustained rate", async () => {
    const c = clock();
    const g = guard(c);
    for (let i = 0; i < 3; i++) await g.acquire();
    expect(c.slept).toEqual([]);
    await g.acquire();
    await g.acquire();
    expect(c.slept).toEqual([500, 500]); // 2 rps
  });

  it("refills while idle, up to the burst size", async () => {
    const c = clock();
    const g = guard(c);
    for (let i = 0; i < 3; i++) await g.acquire();
    c.advance(60_000);
    for (let i = 0; i < 3; i++) await g.acquire();
    expect(c.slept).toEqual([]);
    await g.acquire();
    expect(c.slept).toHaveLength(1);
  });

  it("fails fast with CP_UNAVAILABLE when the queue would be too long", async () => {
    const c = clock();
    // Concurrent callers: the clock does not move while they queue.
    const g = guard(c, { maxQueueWaitMs: 1000, sleep: async () => {} });
    for (let i = 0; i < 3; i++) await g.acquire();
    await g.acquire(); // waits 500 ms
    await g.acquire(); // waits 1000 ms
    const err = (await g.acquire().catch((e: unknown) => e)) as AppError; // would wait 1500 ms
    expect(err).toBeInstanceOf(AppError);
    expect(err).toMatchObject({ status: 503, code: "CP_UNAVAILABLE", details: { reason: "rate_limited", retryAfterSeconds: 2 } });
  });

  it("reads limits from env and falls back on garbage", () => {
    expect(guardOptionsFromEnv({ CP_API_MAX_RPS: "2.5", CP_API_BURST: "10", CP_API_COOLDOWN_SECONDS: "90" } as never)).toMatchObject({ maxRps: 2.5, burst: 10, cooldownSeconds: 90 });
    expect(guardOptionsFromEnv({ CP_API_MAX_RPS: "abc", CP_API_BURST: "0", CP_API_COOLDOWN_SECONDS: "" } as never)).toMatchObject({
      maxRps: CP_GUARD_DEFAULTS.maxRps,
      burst: CP_GUARD_DEFAULTS.burst,
      cooldownSeconds: CP_GUARD_DEFAULTS.cooldownSeconds,
    });
  });
});

describe("CpGuard cool-down", () => {
  it("fails fast with a typed error and a shrinking retryAfterSeconds until the window ends", async () => {
    const c = clock();
    const g = guard(c);
    const err = g.trip(429);
    expect(err).toMatchObject({ status: 503, code: "CP_UNAVAILABLE", details: { reason: "cooldown", retryAfterSeconds: 600 } });
    c.advance(100_000);
    await expect(g.acquire()).rejects.toMatchObject({ code: "CP_UNAVAILABLE", details: { retryAfterSeconds: 500 } });
    c.advance(500_000);
    await expect(g.acquire()).resolves.toBeUndefined();
  });

  it("honours Retry-After and never shortens an active cool-down", () => {
    const c = clock();
    const g = guard(c);
    g.trip(429, 30);
    expect(g.cooldownRemaining()).toBe(30);
    g.trip(429, 5);
    expect(g.cooldownRemaining()).toBe(30);
  });

  it("logs metadata only", () => {
    const log = vi.fn();
    guard(clock(), { log }).trip(403);
    expect(log).toHaveBeenCalledTimes(1);
    expect(log.mock.calls[0]![0]).toBe("[cp-guard] CP refused a call (status 403); cooling down for 600s");
  });

  it("classifies refusals", () => {
    expect(isRefusal(429, undefined)).toBe(true);
    expect(isRefusal(429, "SIV:X:1")).toBe(true);
    expect(isRefusal(403, undefined)).toBe(true);
    expect(isRefusal(403, "SIV:BSC:1")).toBe(false);
    expect(isRefusal(500, undefined)).toBe(false);
    expect(isRefusal(404, undefined)).toBe(false);
    expect(parseRetryAfter("120")).toBe(120);
    expect(parseRetryAfter("Thu, 01 Jan 1970 00:10:00 GMT", 0)).toBe(600);
    expect(parseRetryAfter(null)).toBeUndefined();
    expect(parseRetryAfter("soon")).toBeUndefined();
  });
});

describe("CpClient + guard", () => {
  const mk = (fetchImpl: typeof fetch, g: CpGuard) => new CpClient(fetchImpl, async () => TEST_CONFIG, g);

  it("after one refusal, no further call reaches CP, on any tool", async () => {
    const c = clock();
    const fetchImpl = vi.fn(async () => new Response("quota", { status: 429, headers: { "retry-after": "120" } })) as unknown as typeof fetch;
    const cp = mk(fetchImpl, guard(c));
    await expect(cp.travel("/stations")).rejects.toMatchObject({ code: "CP_UNAVAILABLE", details: { retryAfterSeconds: 120 } });
    await expect(cp.travel("/trains")).rejects.toMatchObject({ code: "CP_UNAVAILABLE" });
    await expect(cp.travel("/trains/2")).rejects.toMatchObject({ code: "CP_UNAVAILABLE" });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("a business error (500 with a SIV code) is not a refusal", async () => {
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({ error: "SIV:SCH:01", message: "no train" }), { status: 500 })) as unknown as typeof fetch;
    const cp = mk(fetchImpl, guard(clock()));
    await expect(cp.travel("/a")).rejects.toMatchObject({ name: "CpApiError", code: "SIV:SCH:01" });
    await expect(cp.travel("/b")).rejects.toMatchObject({ name: "CpApiError" });
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it("the HTTP API answers 503 with CP_UNAVAILABLE, retryAfterSeconds and a Retry-After header", async () => {
    const fetchImpl = (async () => new Response("", { status: 403 })) as unknown as typeof fetch;
    const app = createApp({ cp: mk(fetchImpl, guard(clock())) });
    const res = await app.request("/stations?query=porto");
    expect(res.status).toBe(503);
    expect(res.headers.get("retry-after")).toBe("600");
    expect(await res.json()).toEqual({
      error: {
        code: "CP_UNAVAILABLE",
        message: "CP is not answering right now (it refused our requests). Try again in about 600 seconds.",
        details: { retryAfterSeconds: 600, reason: "cooldown" },
      },
    });
    const again = await app.request("/stations/near?latitude=41&longitude=-8");
    expect(again.status).toBe(503);
  });
});
