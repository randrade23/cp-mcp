/** What another project can import to run this MCP server with tools of its own (see README, "Extend it"). */
export { ApiClient, ApiError } from "./api-client.js";
export { runMcp, type RunOptions } from "./run.js";
export { createServer, DATE_DESC, run, STATION_DESC, type ServerOptions } from "./server.js";
