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
    expect(log.mock.calls[0]![0]).toBe("[cp-guard] CP refused a call (status 403, 0 calls in 3 min); cooling down for 600s");
  });

  it("classifies refusals", () => {
    expect(isRefusal(429, undefined)).toBe(true);
    expect(isRefusal(429, "SIV:X:1")).toBe(true);
    expect(isRefusal(403, undefined)).toBe(true);
    expect(isRefusal(403, "Forbidden")).toBe(true);
    expect(isRefusal(403, "SIV:BSC:1")).toBe(false);
    expect(isRefusal(403, "WS:RES:120")).toBe(false);
    expect(isRefusal(500, undefined)).toBe(false);
    expect(isRefusal(404, undefined)).toBe(false);
    expect(parseRetryAfter("120")).toBe(120);
    expect(parseRetryAfter("Thu, 01 Jan 1970 00:10:00 GMT", 0)).toBe(600);
    expect(parseRetryAfter(null)).toBeUndefined();
    expect(parseRetryAfter("soon")).toBeUndefined();
  });
});

describe("CpGuard and gateway errors", () => {
  it("pauses at the third in a row, longer each time CP still fails, up to the cool-down", () => {
    const c = clock();
    const g = guard(c);
    expect([g.gatewayFailed(502), g.gatewayFailed(504)]).toEqual([undefined, undefined]);
    const pauses = [60, 120, 240, 480, 600, 600].map(() => {
      const err = g.gatewayFailed(502);
      const secs = err?.details?.retryAfterSeconds;
      c.advance(Number(secs) * 1000);
      return [err?.code, secs];
    });
    expect(pauses).toEqual([60, 120, 240, 480, 600, 600].map((s) => ["CP_UNAVAILABLE", s]));
  });

  it("starts over once CP answers", () => {
    const g = guard(clock());
    g.gatewayFailed(502);
    g.gatewayFailed(502);
    g.answered();
    expect([g.gatewayFailed(502), g.gatewayFailed(502)]).toEqual([undefined, undefined]);
    expect(g.gatewayFailed(502)).toMatchObject({ details: { retryAfterSeconds: 60 } });
  });

  it("does not lengthen the pause for calls that were already under way", () => {
    const g = guard(clock());
    for (let i = 0; i < 10; i++) g.gatewayFailed(502);
    expect(g.cooldownRemaining()).toBe(60);
  });

  it("starts again with one call, not a burst", async () => {
    const c = clock();
    const g = guard(c);
    g.trip(429, 30);
    c.advance(30_000);
    await g.acquire();
    expect(c.slept).toEqual([]);
    await g.acquire();
    expect(c.slept).toEqual([500]);
  });

  it("logs the status and how many calls went out in the last 3 minutes", async () => {
    const c = clock();
    const log = vi.fn();
    const g = guard(c, { log });
    await g.acquire();
    c.advance(200_000);
    await g.acquire();
    await g.acquire();
    for (let i = 0; i < 3; i++) g.gatewayFailed(502);
    expect(log.mock.calls.map((x) => x[0])).toEqual([
      "[cp-guard] CP's gateway failed a call (status 502, 1 in a row, 2 calls in 3 min)",
      "[cp-guard] CP's gateway failed a call (status 502, 2 in a row, 2 calls in 3 min)",
      "[cp-guard] CP refused a call (status 502, 2 calls in 3 min); cooling down for 60s",
    ]);
  });

  it("by default stays under the 200 calls in 3 minutes that CP refused", async () => {
    const c = clock();
    const g = new CpGuard({ ...CP_GUARD_DEFAULTS, now: c.now, sleep: c.sleep, log: () => {} });
    const start = c.now();
    let calls = 0;
    for (; c.now() - start < 180_000; calls++) await g.acquire();
    expect(calls).toBeLessThan(135);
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
    await expect(cp.json("travel", "/journeys", { body: {} })).rejects.toMatchObject({ code: "CP_UNAVAILABLE" });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it.each([
    [503, 3],
    [403, 1],
  ])("a gateway's own words in `error` (HTTP %i) are not a CP code: stops after %i", async (status, sent) => {
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({ status, error: "Service Unavailable" }), { status })) as unknown as typeof fetch;
    const cp = mk(fetchImpl, guard(clock()));
    for (let i = 0; i < 10; i++) await cp.travel("/a").catch(() => {});
    expect(fetchImpl).toHaveBeenCalledTimes(sent);
  });

  it("stops calling after three 502s in a row, but not when CP answers in between", async () => {
    const replies = [502, 502, 500, 502, 502, 502, 200];
    const fetchImpl = vi.fn(async () => {
      const status = replies.shift()!;
      return new Response(status === 500 ? JSON.stringify({ error: "SIV:SCH:01" }) : "", { status });
    }) as unknown as typeof fetch;
    const cp = mk(fetchImpl, guard(clock()));
    for (let i = 0; i < 5; i++) await expect(cp.travel("/a")).rejects.toMatchObject({ name: "CpApiError" });
    await expect(cp.travel("/a")).rejects.toMatchObject({ code: "CP_UNAVAILABLE", details: { retryAfterSeconds: 60, reason: "cooldown" } });
    await expect(cp.travel("/a")).rejects.toMatchObject({ code: "CP_UNAVAILABLE" });
    expect(fetchImpl).toHaveBeenCalledTimes(6);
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
