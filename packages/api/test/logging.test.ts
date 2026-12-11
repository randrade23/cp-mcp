import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createApp } from "../src/app.js";
import { CpClient } from "../src/cp/client.js";
import { errorMeta } from "../src/lib/log.js";
import { stations as stationRows } from "./made-up.js";
import { TEST_CONFIG } from "./test-config.js";

const LAT = "41.1839";
const LON = "-8.5381";
const NEAR = `/stations/near?latitude=${LAT}&longitude=${LON}`;
const stations = JSON.stringify(stationRows());

let lines: string[];
beforeEach(() => {
  lines = [];
  const grab = (...args: unknown[]) => void lines.push(args.map((a) => (typeof a === "string" ? a : JSON.stringify(a) + String((a as Error)?.stack ?? ""))).join(" "));
  for (const m of ["log", "info", "warn", "error", "debug"] as const) vi.spyOn(console, m).mockImplementation(grab);
  vi.spyOn(process.stdout, "write").mockImplementation((s) => (grab(String(s)), true));
  vi.spyOn(process.stderr, "write").mockImplementation((s) => (grab(String(s)), true));
});
afterEach(() => vi.restoreAllMocks());

const appWith = (fetchImpl: typeof fetch) => createApp({ cp: new CpClient(fetchImpl, async () => TEST_CONFIG) });
const echoes = (s: string) => /41\.18|8\.53|latitude|longitude/.test(s);

describe("logs carry metadata only", () => {
  it("logs nothing on success, whatever the arguments", async () => {
    const app = appWith((async () => new Response(stations, { status: 200 })) as unknown as typeof fetch);
    const res = await app.request(NEAR);
    expect(res.status).toBe(200);
    expect(lines).toEqual([]);
  });

  it("logs nothing for a rejected request", async () => {
    const res = await appWith((async () => new Response("[]")) as unknown as typeof fetch).request(`/stations/near?latitude=${LAT}&longitude=oops`);
    expect(res.status).toBe(400);
    expect(lines.join("\n")).not.toMatch(/41\.18|oops/);
  });

  it("an unexpected error whose message echoes the arguments logs only name, code, route, status and duration", async () => {
    const boom = Object.assign(new Error(`fetch failed: /stations?lat=${LAT},${LON}`), { code: "ECONNRESET", cause: new Error(`${LAT},${LON}`) });
    const res = await appWith((async () => Promise.reject(boom)) as unknown as typeof fetch).request(NEAR);
    expect(res.status).toBe(500);
    expect(lines).toHaveLength(1);
    expect(echoes(lines[0]!)).toBe(false);
    const entry = JSON.parse(lines[0]!) as Record<string, unknown>;
    expect(entry).toMatchObject({ route: "/stations/near", method: "GET", status: 500, error: { name: "Error", code: "ECONNRESET" } });
    expect(typeof entry.durationMs).toBe("number");
    expect(Object.keys(entry).sort()).toEqual(["durationMs", "error", "level", "method", "msg", "route", "status"]);
  });

  it("a CP error that echoes the arguments is logged without its message or body", async () => {
    const body = JSON.stringify({ error: "SIV:BSC:1", message: `Bad coordinates ${LAT},${LON}` });
    const res = await appWith((async () => new Response(body, { status: 400 })) as unknown as typeof fetch).request(NEAR);
    expect(res.status).toBe(502);
    expect(lines).toHaveLength(1);
    expect(echoes(lines[0]!)).toBe(false);
    expect(JSON.parse(lines[0]!)).toMatchObject({ route: "/stations/near", status: 502, error: { name: "CpApiError" } });
  });

  it("an upstream timeout is logged as metadata", async () => {
    const err = Object.assign(new Error(`timed out ${LAT},${LON}`), { name: "TimeoutError" });
    const res = await appWith((async () => Promise.reject(err)) as unknown as typeof fetch).request(NEAR);
    expect(res.status).toBe(504);
    expect(echoes(lines.join("\n"))).toBe(false);
    expect(JSON.parse(lines[0]!)).toMatchObject({ status: 504, error: { name: "TimeoutError" } });
  });

  it("logs the route pattern, not path parameters", async () => {
    const res = await appWith((async () => Promise.reject(new Error("x"))) as unknown as typeof fetch).request("/stations/90-110/board");
    expect(res.status).toBe(500);
    expect(JSON.parse(lines[0]!).route).toBe("/stations/:station/board");
  });

  it("errorMeta drops free-text names and codes", () => {
    expect(errorMeta({ name: `E ${LAT},${LON}`, code: `${LAT},${LON}` })).toEqual({ name: "Error" });
    expect(errorMeta("41.1839,-8.5381")).toEqual({ name: "Error" });
    expect(errorMeta(null)).toEqual({ name: "Error" });
  });
});
