import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import type { ApiClient } from "./api-client.js";
import { startHttp } from "./http.js";

export interface RunOptions {
  /** The name in the log lines. */
  name: string;
  api: ApiClient;
  createMcpServer: () => McpServer;
}

/** Runs the MCP server over stdio or HTTP, as MCP_TRANSPORT and the MCP_HTTP_* variables say. */
export async function runMcp({ name, api, createMcpServer }: RunOptions): Promise<void> {
  const transport = process.env.MCP_TRANSPORT || "stdio";
  if (transport === "stdio") {
    await createMcpServer().connect(new StdioServerTransport());
    console.error(`${name}: MCP server running on stdio`);
  } else if (transport === "http") {
    const http = await startHttp({
      createMcpServer,
      host: process.env.MCP_HTTP_HOST || "127.0.0.1",
      port: Number(process.env.MCP_HTTP_PORT || 8797),
      token: process.env.MCP_HTTP_TOKEN || undefined,
      probeApi: () => api.ping(),
    });
    console.error(`${name}: MCP server listening on ${http.url}/mcp (streamable HTTP)`);
    const shutdown = () => {
      console.error(`${name}: shutting down`);
      http.close().then(
        () => process.exit(0),
        () => process.exit(1),
      );
      setTimeout(() => process.exit(1), 10_000).unref();
    };
    process.on("SIGTERM", shutdown);
    process.on("SIGINT", shutdown);
  } else {
    console.error(`${name}: unknown MCP_TRANSPORT "${transport}" (expected "stdio" or "http")`);
    process.exit(1);
  }
}
