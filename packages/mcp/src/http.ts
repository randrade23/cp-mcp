import { timingSafeEqual } from "node:crypto";
import { createServer as createHttpServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { logRequestError } from "./log.js";
import { cachedReady } from "./ready.js";

export interface HttpOptions {
  /** Builds a fresh MCP server per request (stateless mode). */
  createMcpServer: () => McpServer;
  host?: string;
  port?: number;
  /** When set, `POST /mcp` requires `Authorization: Bearer <token>`. */
  token?: string;
  /** Resolves when the API container answers (GET /readyz); omitted, the server is ready once it listens. */
  probeApi?: () => Promise<void>;
}

function sendJson(res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}): void {
  res.writeHead(status, { "Content-Type": "application/json", ...headers });
  res.end(JSON.stringify(body));
}

function rpcError(res: ServerResponse, status: number, code: number, message: string, headers?: Record<string, string>): void {
  sendJson(res, status, { jsonrpc: "2.0", error: { code, message }, id: null }, headers);
}

function tokenMatches(header: string | undefined, token: string): boolean {
  const given = Buffer.from(header ?? "");
  const expected = Buffer.from(`Bearer ${token}`);
  return given.length === expected.length && timingSafeEqual(given, expected);
}

async function readJson(req: IncomingMessage, limit = 4 * 1024 * 1024): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > limit) throw new RangeError("Request body too large");
    chunks.push(chunk as Buffer);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

async function handleMcp(req: IncomingMessage, res: ServerResponse, opts: HttpOptions): Promise<void> {
  if (opts.token && !tokenMatches(req.headers.authorization, opts.token)) {
    return rpcError(res, 401, -32001, "Missing or invalid bearer token.", { "WWW-Authenticate": "Bearer" });
  }
  if (req.method !== "POST") {
    // Stateless: no server-initiated SSE stream and no sessions to terminate.
    return rpcError(res, 405, -32000, "Method not allowed.", { Allow: "POST" });
  }
  let body: unknown;
  try {
    body = await readJson(req);
  } catch (err) {
    const tooLarge = err instanceof RangeError;
    return rpcError(res, tooLarge ? 413 : 400, tooLarge ? -32000 : -32700, tooLarge ? "Request body too large." : "Parse error.");
  }
  const startedAt = Date.now();
  const server = opts.createMcpServer();
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
  res.on("close", () => {
    void transport.close();
    void server.close();
  });
  try {
    await server.connect(transport);
    await transport.handleRequest(req, res, body);
  } catch (err) {
    logRequestError({ status: 500, durationMs: Date.now() - startedAt, err, body });
    if (!res.headersSent) rpcError(res, 500, -32603, "Internal server error.");
  }
}

export function createHttpHandlerServer(opts: HttpOptions): Server {
  const ready = opts.probeApi ? cachedReady(opts.probeApi) : async () => ({ ready: true });
  return createHttpServer((req, res) => {
    const path = (req.url ?? "/").split("?")[0];
    if (path === "/healthz" && (req.method === "GET" || req.method === "HEAD")) return sendJson(res, 200, { ok: true });
    if (path === "/readyz" && (req.method === "GET" || req.method === "HEAD")) {
      return void ready().then((r) => sendJson(res, r.ready ? 200 : 503, r));
    }
    if (path === "/mcp") return void handleMcp(req, res, opts);
    sendJson(res, 404, { error: "Not found" });
  });
}

/** Starts the stateless Streamable HTTP server; resolves once it is listening. */
export async function startHttp(opts: HttpOptions): Promise<{ server: Server; url: string; close: () => Promise<void> }> {
  const server = createHttpHandlerServer(opts);
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(opts.port ?? 8797, opts.host ?? "127.0.0.1", () => resolve());
  });
  const { address, port } = server.address() as AddressInfo;
  const host = address.includes(":") ? `[${address}]` : address;
  return {
    server,
    url: `http://${host}:${port}`,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
        server.closeIdleConnections();
      }),
  };
}
