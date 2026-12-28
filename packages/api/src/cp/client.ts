import { CpGuard, isGatewayFailure, isRefusal, parseRetryAfter } from "../lib/cp-guard.js";
import { createConfigLoader, type ConfigLoader } from "./config.js";

/** Error returned by the CP gateway. CP errors look like {status, error:"SIV:BSC:5158", message, description}. */
export class CpApiError extends Error {
  constructor(
    readonly httpStatus: number,
    readonly code: string | undefined,
    message: string,
    readonly body: unknown,
  ) {
    super(message);
    this.name = "CpApiError";
  }
}

export interface CpRequestOptions {
  method?: "GET" | "POST" | "PUT" | "DELETE";
  body?: unknown;
  /** Sent besides the gateway's own headers. */
  headers?: Record<string, string>;
  timeoutMs?: number;
}

const USER_AGENT = "cp-mcp/0.1";

export class CpClient {
  private readonly loadConfig: ConfigLoader;

  constructor(
    private readonly fetchImpl: typeof fetch = fetch,
    loadConfig?: ConfigLoader,
    /** One guard per process: shared by every call so the limit and the cool-down are global. */
    private readonly guard: CpGuard = new CpGuard(),
  ) {
    this.loadConfig = loadConfig ?? createConfigLoader(fetchImpl);
  }

  travel<T>(path: string, opts: CpRequestOptions = {}): Promise<T> {
    return this.json<T>("travel", path, opts);
  }

  /** The JSON answer of one of the gateway's services (see `CP_SERVICES`). */
  async json<T>(service: string, path: string, opts: CpRequestOptions = {}): Promise<T> {
    const res = await this.raw(service, path, opts, "application/json");
    const text = await res.text();
    if (!text) return undefined as T;
    try {
      return JSON.parse(text) as T;
    } catch {
      return text as T;
    }
  }

  /** Every call to CP goes through here, and so through the guard. Throws unless the answer is a success. */
  async raw(service: string, path: string, opts: CpRequestOptions, accept: string): Promise<Response> {
    const cfg = await this.loadConfig();
    const target = cfg.services[service];
    if (!target) throw new Error(`No CP gateway config for the service "${service}".`);
    const headers: Record<string, string> = {
      Accept: accept,
      "User-Agent": USER_AGENT,
      "X-Api-Key": target.key,
      "x-cp-connect-id": cfg.connectId,
      "x-cp-connect-secret": cfg.connectSecret,
      ...opts.headers,
    };
    if (opts.body !== undefined) headers["Content-Type"] = "application/json";

    await this.guard.acquire();
    const res = await this.fetchImpl(target.url + path, {
      method: opts.method ?? (opts.body !== undefined ? "POST" : "GET"),
      headers,
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
      signal: AbortSignal.timeout(opts.timeoutMs ?? 30_000),
    });

    if (!res.ok) {
      const text = await res.text().catch(() => "");
      let body: unknown = text;
      try {
        body = JSON.parse(text);
      } catch {
        /* not JSON */
      }
      const b = (typeof body === "object" && body ? body : {}) as { error?: string; message?: string; description?: string };
      const retryAfter = parseRetryAfter(res.headers.get("retry-after"));
      if (isRefusal(res.status, b.error)) throw this.guard.trip(res.status, retryAfter);
      if (isGatewayFailure(res.status, b.error)) {
        const paused = this.guard.gatewayFailed(res.status, retryAfter);
        if (paused) throw paused;
      } else this.guard.answered();
      const msg = b.message || b.description || `CP ${service} API ${res.status} on ${path}`;
      throw new CpApiError(res.status, b.error, msg.trim(), body);
    }
    this.guard.answered();
    return res;
  }
}
