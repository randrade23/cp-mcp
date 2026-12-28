#!/usr/bin/env node
import { ApiClient } from "./api-client.js";
import { runMcp } from "./run.js";
import { createServer } from "./server.js";

const api = new ApiClient(process.env.CP_API_URL ?? "http://127.0.0.1:8787", process.env.CP_API_TOKEN || undefined);
const prices = ["1", "true"].includes((process.env.MCP_PRICES ?? "").toLowerCase());
await runMcp({ name: "cp-mcp", api, createMcpServer: () => createServer(api, { prices }) });
