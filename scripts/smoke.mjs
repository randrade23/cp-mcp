#!/usr/bin/env node
// Smoke test for a running cp-mcp server: connects over Streamable HTTP, lists tools and asserts
// the exact read-only tool set. Never calls a tool, so it causes no upstream traffic.
// Usage: node scripts/smoke.mjs http://localhost:8797/mcp   (MCP_HTTP_TOKEN is sent as bearer if set)
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

const EXPECTED = ["find_stations", "find_stations_near", "get_station_board", "get_train_status", "list_stations", "search_trains"];
const url = process.argv[2];
if (!url) {
  console.error("usage: node scripts/smoke.mjs <mcp-url>");
  process.exit(2);
}

const token = process.env.MCP_HTTP_TOKEN;
const client = new Client({ name: "cp-mcp-smoke", version: "0.0.0" });
try {
  await client.connect(
    new StreamableHTTPClientTransport(new URL(url), { requestInit: token ? { headers: { Authorization: `Bearer ${token}` } } : undefined }),
  );
  const names = (await client.listTools()).tools.map((t) => t.name).sort();
  const same = names.length === EXPECTED.length && names.every((n, i) => n === EXPECTED[i]);
  if (!same) {
    console.error(`FAIL: expected tools [${EXPECTED.join(", ")}], got [${names.join(", ")}]`);
    process.exit(1);
  }
  console.log(`OK: ${names.length} read-only tools: ${names.join(", ")}`);
} catch (err) {
  console.error("FAIL:", err instanceof Error ? err.message : err);
  process.exit(1);
} finally {
  await client.close().catch(() => {});
}
