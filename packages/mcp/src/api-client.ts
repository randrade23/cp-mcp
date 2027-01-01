/** Minimal HTTP client for the cp-mcp API. The MCP server holds no CP logic of its own. */

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

export class ApiClient {
  constructor(
    private readonly baseUrl: string,
    private readonly token?: string,
    private readonly fetchImpl: (url: string, init?: RequestInit) => Promise<Response> = fetch,
  ) {}

  /** Whether the API container answers its own /healthz (local: it never touches the operator's service). */
  async ping(timeoutMs = 2_000): Promise<void> {
    const res = await this.fetchImpl(this.baseUrl.replace(/\/$/, "") + "/healthz", { signal: AbortSignal.timeout(timeoutMs) });
    if (!res.ok) throw new Error(`API /healthz answered ${res.status}`);
  }

  async get<T>(path: string, query?: Record<string, string | number | boolean | undefined>): Promise<T> {
    const res = await this.fetch("GET", withQuery(path, query));
    return (await res.json()) as T;
  }

  /** Any call to the API; throws an ApiError unless the answer is a success. */
  async fetch(method: string, path: string, body?: unknown): Promise<Response> {
    const headers: Record<string, string> = { Accept: "application/json" };
    if (body !== undefined) headers["Content-Type"] = "application/json";
    if (this.token) headers.Authorization = `Bearer ${this.token}`;
    let res: Response;
    try {
      res = await this.fetchImpl(this.baseUrl.replace(/\/$/, "") + path, {
        method,
        headers,
        body: body !== undefined ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(60_000),
      });
    } catch (err) {
      throw new ApiError(0, "API_UNREACHABLE", `Could not reach the cp-mcp API at ${this.baseUrl}: ${String(err)}`);
    }
    if (!res.ok) {
      const payload = (await res.json().catch(() => ({}))) as { error?: { code?: string; message?: string; details?: unknown } };
      throw new ApiError(res.status, payload.error?.code ?? "HTTP_" + res.status, payload.error?.message ?? res.statusText, payload.error?.details);
    }
    return res;
  }
}

function withQuery(path: string, query?: Record<string, string | number | boolean | undefined>): string {
  if (!query) return path;
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(query)) if (v !== undefined && v !== "") qs.set(k, String(v));
  const s = qs.toString();
  return s ? `${path}?${s}` : path;
}
