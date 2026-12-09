import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { afterEach, describe, expect, it } from "vitest";
import { startHttp } from "../src/http.js";
import { createServer } from "../src/server.js";
import { READ_ONLY_TOOLS, fakeApi } from "./helpers.js";

type Started = Awaited<ReturnType<typeof startHttp>>;
const running: Started[] = [];

async function start(opts: { readOnly?: boolean; token?: string } = {}) {
  const s = await startHttp({
    createMcpServer: () => createServer(fakeApi(), { readOnly: opts.readOnly }),
    host: "127.0.0.1",
    port: 0,
    token: opts.token,
  });
  running.push(s);
  return s;
}

afterEach(async () => {
  await Promise.all(running.splice(0).map((s) => s.close()));
});

async function listTools(url: string, headers?: Record<string, string>) {
  const client = new Client({ name: "test", version: "0.0.0" });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${url}/mcp`), { requestInit: { headers } }));
  try {
    return (await client.listTools()).tools.map((t) => t.name).sort();
  } finally {
    await client.close();
  }
}

describe("HTTP transport", () => {
  it("serves /healthz", async () => {
    const { url } = await start();
    const res = await fetch(`${url}/healthz`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
  });

  it("answers initialize + tools/list over Streamable HTTP", async () => {
    const { url } = await start();
    expect(await listTools(url)).toEqual(READ_ONLY_TOOLS);
  });

  it("respects read-only mode", async () => {
    const { url } = await start({ readOnly: true });
    expect(await listTools(url)).toEqual(READ_ONLY_TOOLS);
  });

  it("calls a tool over HTTP", async () => {
    const { url } = await start({ readOnly: true });
    const client = new Client({ name: "test", version: "0.0.0" });
    await client.connect(new StreamableHTTPClientTransport(new URL(`${url}/mcp`)));
    const res = await client.callTool({ name: "find_stations", arguments: { query: "Porto" } });
    expect(res.isError).toBeFalsy();
    await client.close();
  });

  it("rejects GET and DELETE on /mcp with 405", async () => {
    const { url } = await start();
    for (const method of ["GET", "DELETE"]) {
      const res = await fetch(`${url}/mcp`, { method });
      expect(res.status).toBe(405);
      expect(res.headers.get("allow")).toBe("POST");
    }
  });

  it("returns 404 for other paths and 400 for invalid JSON", async () => {
    const { url } = await start();
    expect((await fetch(`${url}/nope`)).status).toBe(404);
    const res = await fetch(`${url}/mcp`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{" });
    expect(res.status).toBe(400);
  });

  describe("bearer token", () => {
    it("is required on /mcp when configured", async () => {
      const { url } = await start({ token: "s3cret" });
      const init = { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" };
      expect((await fetch(`${url}/mcp`, init)).status).toBe(401);
      expect((await fetch(`${url}/mcp`, { ...init, headers: { ...init.headers, Authorization: "Bearer wrong" } })).status).toBe(401);
      await expect(listTools(url)).rejects.toThrow();
      expect(await listTools(url, { Authorization: "Bearer s3cret" })).toEqual(READ_ONLY_TOOLS);
    });

    it("leaves /healthz open", async () => {
      const { url } = await start({ token: "s3cret" });
      expect((await fetch(`${url}/healthz`)).status).toBe(200);
    });
  });
});
