#!/usr/bin/env node
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { ApiClient } from "./api-client.js";
import { startHttp } from "./http.js";
import { createServer } from "./server.js";

const api = new ApiClient(process.env.CP_API_URL ?? "http://127.0.0.1:8787", process.env.CP_API_TOKEN || undefined);
const readOnly = ["1", "true"].includes((process.env.MCP_READONLY ?? "").toLowerCase());
const make = () => createServer(api, { readOnly });
const transport = process.env.MCP_TRANSPORT || "stdio";

if (transport === "stdio") {
  await make().connect(new StdioServerTransport());
  console.error(`cp-mcp: MCP server running on stdio${readOnly ? " (read-only)" : ""}`);
} else if (transport === "http") {
  const http = await startHttp({
    createMcpServer: make,
    host: process.env.MCP_HTTP_HOST || "127.0.0.1",
    port: Number(process.env.MCP_HTTP_PORT || 8797),
    token: process.env.MCP_HTTP_TOKEN || undefined,
    probeApi: () => api.ping(),
  });
  console.error(`cp-mcp: MCP server listening on ${http.url}/mcp (streamable HTTP${readOnly ? ", read-only" : ""})`);
  const shutdown = () => {
    console.error("cp-mcp: shutting down");
    http.close().then(
      () => process.exit(0),
      () => process.exit(1),
    );
    setTimeout(() => process.exit(1), 10_000).unref();
  };
  process.on("SIGTERM", shutdown);
  process.on("SIGINT", shutdown);
} else {
  console.error(`cp-mcp: unknown MCP_TRANSPORT "${transport}" (expected "stdio" or "http")`);
  process.exit(1);
}
