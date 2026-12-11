import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { startHttp } from "../src/http.js";
import { errorMeta, rpcMeta } from "../src/log.js";
import { createServer } from "../src/server.js";
import { fakeApi } from "./helpers.js";

const LAT = 41.1839;
const LON = -8.5381;

let lines: string[];
beforeEach(() => {
  lines = [];
  const grab = (...args: unknown[]) => void lines.push(args.map((a) => (typeof a === "string" ? a : JSON.stringify(a) + String((a as Error)?.stack ?? ""))).join(" "));
  for (const m of ["log", "info", "warn", "error", "debug"] as const) vi.spyOn(console, m).mockImplementation(grab);
  vi.spyOn(process.stdout, "write").mockImplementation((s) => (grab(String(s)), true));
  vi.spyOn(process.stderr, "write").mockImplementation((s) => (grab(String(s)), true));
});
afterEach(() => vi.restoreAllMocks());

const echoes = (s: string) => /41\.18|8\.53|latitude|longitude/.test(s);
const callBody = JSON.stringify({
  jsonrpc: "2.0",
  id: 1,
  method: "tools/call",
  params: { name: "find_stations_near", arguments: { latitude: LAT, longitude: LON } },
});
const post = (url: string) =>
  fetch(`${url}/mcp`, { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream" }, body: callBody });

describe("HTTP transport logs metadata only", () => {
  it("logs nothing when a tool call succeeds", async () => {
    const api = fakeApi();
    const s = await startHttp({ createMcpServer: () => createServer(api), host: "127.0.0.1", port: 0 });
    const client = new Client({ name: "test", version: "0.0.0" });
    await client.connect(new StreamableHTTPClientTransport(new URL(`${s.url}/mcp`)));
    await client.callTool({ name: "find_stations_near", arguments: { latitude: LAT, longitude: LON } });
    await client.close();
    await s.close();
    expect(api.get).toHaveBeenCalled();
    expect(lines).toEqual([]);
  });

  it("logs nothing when the tool fails inside the API call (the error goes to the caller, not the log)", async () => {
    const api = fakeApi();
    api.get.mockRejectedValue(new Error(`upstream said no for ${LAT},${LON}`));
    const s = await startHttp({ createMcpServer: () => createServer(api), host: "127.0.0.1", port: 0 });
    const client = new Client({ name: "test", version: "0.0.0" });
    await client.connect(new StreamableHTTPClientTransport(new URL(`${s.url}/mcp`)));
    const res = await client.callTool({ name: "find_stations_near", arguments: { latitude: LAT, longitude: LON } });
    await client.close();
    await s.close();
    expect(res.isError).toBe(true);
    expect(lines.join("\n")).not.toMatch(/41\.18|8\.53/);
  });

  it("logs the tool name, error name and code, status and duration when handling throws, never the arguments", async () => {
    const broken = {
      connect: async () => {
        throw Object.assign(new Error(`bad request near ${LAT},${LON}`), { code: "ERR_BROKEN" });
      },
      close: async () => {},
    } as unknown as McpServer;
    const s = await startHttp({ createMcpServer: () => broken, host: "127.0.0.1", port: 0 });
    const res = await post(s.url);
    await s.close();
    expect(res.status).toBe(500);
    expect(lines).toHaveLength(1);
    expect(echoes(lines[0]!)).toBe(false);
    const entry = JSON.parse(lines[0]!) as Record<string, unknown>;
    expect(entry).toMatchObject({ method: "tools/call", tool: "find_stations_near", status: 500, error: { name: "Error", code: "ERR_BROKEN" } });
    expect(typeof entry.durationMs).toBe("number");
    expect(Object.keys(entry).sort()).toEqual(["durationMs", "error", "level", "method", "msg", "status", "tool"]);
  });
});

describe("log helpers", () => {
  it("rpcMeta never returns arguments and drops odd names", () => {
    expect(rpcMeta(JSON.parse(callBody))).toEqual({ method: "tools/call", tool: "find_stations_near" });
    expect(rpcMeta([JSON.parse(callBody)])).toEqual({ method: "tools/call", tool: "find_stations_near" });
    expect(rpcMeta({ method: "tools/call", params: { name: `${LAT},${LON} ok` } })).toEqual({ method: "tools/call" });
    expect(rpcMeta("41.1839,-8.5381")).toEqual({});
  });
  it("errorMeta keeps only identifier-like name and code", () => {
    expect(errorMeta({ name: "TypeError", code: "ECONNRESET", message: "41.1839,-8.5381" })).toEqual({ name: "TypeError", code: "ECONNRESET" });
    expect(errorMeta({ name: `x ${LAT}`, code: 41.1839 })).toEqual({ name: "Error" });
  });
});
