import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { describe, expect, it } from "vitest";
import { createServer } from "../src/server.js";
import { READ_ONLY_TOOLS, fakeApi } from "./helpers.js";

async function connect(opts?: { readOnly?: boolean }, api = fakeApi()) {
  const server = createServer(api, opts);
  const client = new Client({ name: "test", version: "0.0.0" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  return { client, api };
}

const names = async (client: Client) => (await client.listTools()).tools.map((t) => t.name).sort();

describe("createServer", () => {
  it("registers every tool by default", async () => {
    const { client } = await connect();
    expect(await names(client)).toEqual(READ_ONLY_TOOLS);
  });

  it("registers the same tools in read-only mode", async () => {
    const { client } = await connect({ readOnly: true });
    expect(await names(client)).toEqual(READ_ONLY_TOOLS);
  });

  it("forwards a read-only tool call to the API", async () => {
    const { client, api } = await connect({ readOnly: true });
    const res = await client.callTool({ name: "find_stations", arguments: { query: "Porto" } });
    expect(res.isError).toBeFalsy();
    expect(api.get).toHaveBeenCalledWith("/stations", { query: "Porto", limit: undefined });
  });
});
