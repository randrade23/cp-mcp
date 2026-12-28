import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { describe, expect, it } from "vitest";
import { createServer, run, type ServerOptions } from "../src/server.js";
import { TOOLS, fakeApi } from "./helpers.js";

async function connect(opts?: ServerOptions, api = fakeApi()) {
  const server = createServer(api, opts);
  const client = new Client({ name: "test", version: "0.0.0" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  return { client, api };
}

describe("createServer", () => {
  it.each([false, true])("registers the lookup tools, all read-only (prices: %s)", async (prices) => {
    const { client } = await connect({ prices });
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual(TOOLS);
    expect(tools.every((t) => t.annotations?.readOnlyHint)).toBe(true);
  });

  it("adds another project's tools and instructions after its own", async () => {
    const plain = (await connect()).client.getInstructions();
    const { client } = await connect({
      extraInstructions: "Extra tools too.",
      extend: (server) => server.registerTool("extra", { inputSchema: {} }, () => run(async () => ({ hello: 1 }))),
    });
    expect((await client.listTools()).tools.map((t) => t.name).sort()).toEqual(["extra", ...TOOLS]);
    expect(client.getInstructions()).toBe(`${plain} Extra tools too.`);
    const res = await client.callTool({ name: "extra", arguments: {} });
    expect(res.content).toEqual([{ type: "text", text: '{"hello":1}' }]);
  });

  it("forwards a tool call to the API", async () => {
    const { client, api } = await connect();
    const res = await client.callTool({ name: "find_stations", arguments: { query: "Porto" } });
    expect(res.isError).toBeFalsy();
    expect(api.get).toHaveBeenCalledWith("/stations", { query: "Porto", limit: undefined });
  });

  it("list_stations is read-only, takes no arguments and forwards to the catalogue route", async () => {
    const { client, api } = await connect();
    const tool = (await client.listTools()).tools.find((t) => t.name === "list_stations");
    expect(tool?.annotations?.readOnlyHint).toBe(true);
    expect(tool?.inputSchema.properties ?? {}).toEqual({});
    expect(tool?.description).toMatch(/rarely/i);
    const res = await client.callTool({ name: "list_stations", arguments: {} });
    expect(res.isError).toBeFalsy();
    expect(api.get).toHaveBeenCalledWith("/stations/catalogue");
  });

  it("find_stations_near is read-only and forwards coordinates", async () => {
    const { client, api } = await connect();
    const tool = (await client.listTools()).tools.find((t) => t.name === "find_stations_near");
    expect(tool?.annotations?.readOnlyHint).toBe(true);
    expect(tool?.description).toMatch(/do not guess/i);
    const res = await client.callTool({
      name: "find_stations_near",
      arguments: { latitude: 41.1975, longitude: -8.5464, limit: 3, max_distance_km: 10 },
    });
    expect(res.isError).toBeFalsy();
    expect(api.get).toHaveBeenCalledWith("/stations/near", { latitude: 41.1975, longitude: -8.5464, limit: 3, max_distance_km: 10 });
  });

  it("find_stations_near rejects out-of-range input", async () => {
    const { client, api } = await connect();
    const bad = [
      { latitude: 91, longitude: 0 },
      { latitude: 41, longitude: -8, limit: 21 },
      { latitude: 41, longitude: -8, max_distance_km: -1 },
      { latitude: 41 },
    ];
    for (const arguments_ of bad) {
      const res = await client.callTool({ name: "find_stations_near", arguments: arguments_ }).catch((e: unknown) => e);
      expect(res instanceof Error || (res as { isError?: boolean }).isError).toBeTruthy();
    }
    expect(api.get).not.toHaveBeenCalled();
  });
});

describe("CP unavailable", () => {
  it("is a tool error result carrying the code and retryAfterSeconds, not a crash", async () => {
    const { ApiError } = await import("../src/api-client.js");
    const api = fakeApi();
    api.get.mockRejectedValueOnce(
      new ApiError(503, "CP_UNAVAILABLE", "CP is not answering right now (it refused our requests). Try again in about 600 seconds.", {
        retryAfterSeconds: 600,
        reason: "cooldown",
      }),
    );
    const { client } = await connect({}, api);
    const res = await client.callTool({ name: "get_station_board", arguments: { station: "Porto Campanhã" } });
    expect(res.isError).toBe(true);
    const text = (res.content as { text: string }[])[0]!.text;
    expect(text).toMatch(/^CP_UNAVAILABLE: /);
    expect(text).toContain('"retryAfterSeconds":600');
  });
});
