# cp-mcp

An unofficial MCP server for **CP – Comboios de Portugal**. It can:

- search trains between two stations on a day, with prices if you want them
- show live departure and arrival boards
- report where a train is, how late it is and whether it's cancelled

It only looks things up: it can't buy or reserve anything.

```
agent ──MCP/stdio or HTTP──▶ packages/mcp ──HTTP──▶ packages/api ──HTTPS──▶ CP API gateway (private)
                     (thin tool layer)      (our REST API: CP client,
                                             normalisation, rules)
```

- **`packages/api`** is a Hono REST API. It talks to CP's private gateway (`api-gateway.cp.pt`) and normalises CP's responses.
- **`packages/mcp`** is the MCP server. Each tool makes one HTTP call to the API, and nothing else.

> [!WARNING]
> **Unofficial project, not affiliated with or endorsed by CP – Comboios de Portugal.**
> It uses CP's undocumented web API, which can change or stop working at any time.
> Each user runs it on their own machine, with their own data, and is responsible for following CP's terms of use.
> Provided as is, without warranty (see [LICENSE](LICENSE)).

## Run

```bash
pnpm install
pnpm dev:api            # http://127.0.0.1:8787
```

MCP client config (e.g. Claude Desktop / Claude Code):

```json
{
  "mcpServers": {
    "cp": {
      "command": "npx",
      "args": ["tsx", "/ABS/PATH/cp-mcp/packages/mcp/src/index.ts"],
      "env": { "CP_API_URL": "http://127.0.0.1:8787" }
    }
  }
}
```

(Or run `pnpm build` and use `node packages/mcp/dist/index.js`.)

### HTTP transport

By default the MCP server speaks stdio. Set `MCP_TRANSPORT=http` to serve MCP Streamable HTTP instead (stateless: a fresh server per request):

```bash
MCP_TRANSPORT=http CP_API_URL=http://127.0.0.1:8787 node packages/mcp/dist/index.js
# POST http://127.0.0.1:8797/mcp   GET http://127.0.0.1:8797/healthz
```

- `POST /mcp` is the MCP endpoint. `GET`/`DELETE` return `405`, since there are no sessions or server-initiated streams.
- `GET /healthz` returns `200 {"ok":true}` and never touches the API or CP.
- `GET /readyz` (no auth) is 200 when the API container answers its own `/healthz` and 503 when it does not (checked with a 2 s timeout, cached 5 s, 2 s after a failure); it never touches the operator's service, so an upstream outage keeps it ready. Docker healthchecks stay on `/healthz`, so a down API never restarts the MCP container.
- With `MCP_HTTP_TOKEN` set, `/mcp` requires `Authorization: Bearer <token>` (`/healthz` stays open).
- The server shuts down gracefully on `SIGTERM`.

### Service notices

`notices` in a train search, a board or a train's status are CP's own messages, after the ones kept by hand in `packages/api/src/services/notices-data.ts` for what those may not say (a strike, a closure). To add one, append an entry:

```ts
{
  id: "greve-exemplo",
  sourceUrl: "https://…",      // where it was announced
  publishedAt: "2026-12-18",
  text: "Greve … das 20h00 de … às 06h00 de …",   // Portuguese, our own words, at most 200 characters
  period: { from: "2026-12-31T20:00", until: "2027-01-01T06:00" },   // Lisbon time
}
```

Answers about a date the period touches carry it. It expires at `until` with nothing to deploy. unir-mcp, metroporto-mcp and stcp-mcp take the same `period`.

### Prices

`search_trains` answers compactly by default, for a chat assistant: no prices. `MCP_PRICES=1` (works with both transports) gives everything the REST API returns, with prices per class, and lets the caller set `passengers` and `travelClass`.

### Extend it

Both packages can be imported by another project that adds routes and tools of its own. Install them from git at a fixed commit (pnpm builds them on install, so list them in `onlyBuiltDependencies`):

```json
"@cp-mcp/api": "git+https://github.com/randrade23/cp-mcp.git#<commit>&path:/packages/api",
"@cp-mcp/mcp": "git+https://github.com/randrade23/cp-mcp.git#<commit>&path:/packages/mcp"
```

```ts
// API: own routes, behind the same token, error answers and CP limiter.
startApi(createApp({ extend: (app, { cp, stations, realtime }) => app.get("/mine", …) }));

// MCP server: own tools.
const createMcpServer = () => createServer(api, { extend: (server) => server.registerTool("mine", …), extraInstructions: "…" });
await runMcp({ name: "my-mcp", api, createMcpServer });
```

`CpClient.json` and `CpClient.raw` call any of the gateway's services named in the list given to `createConfigLoader` (`CP_SERVICES` by default). Two copies of the API each keep their own count of calls to CP: if both run behind one address, lower `CP_API_MAX_RPS` and `CP_API_BURST` in both.

### Docker

The `Dockerfile` has two targets, both on distroless Node 22 (non-root):

| Target | Image | Port | Defaults |
|---|---|---|---|
| `api` | `ghcr.io/randrade23/cp-mcp-api` | 8787 | `HOST=0.0.0.0`; healthcheck path `/healthz` |
| `server` | `ghcr.io/randrade23/cp-mcp-server` | 8797 | `MCP_TRANSPORT=http`, `MCP_HTTP_HOST=0.0.0.0`; needs `CP_API_URL` |

```bash
docker compose up -d --build      # api + MCP server; only :8797 is published
node scripts/smoke.mjs http://localhost:8797/mcp   # asserts the tool set, calls no tool
docker compose down
```

The images are built by CI and pushed to GHCR (amd64 and arm64) on pushes to `main` (`latest`, `sha-<short>`) and `v*` tags (semver). The images have no shell, so healthchecks use `node -e "fetch(...)"`. The API serves `GET /healthz` (and `/health`) without the bearer token. It loads CP's gateway config lazily on the first CP request, so the containers start and report healthy without reaching CP.

### Env

| Var | Where | Default |
|---|---|---|
| `PORT`, `HOST` | api | `8787`, `127.0.0.1` |
| `CP_API_TOKEN` | api + mcp | unset; when set, the API requires `Authorization: Bearer …` |
| `CP_TRAVEL_API_KEY`, `CP_CONNECT_ID`, `CP_CONNECT_SECRET`, `CP_TRAVEL_API_URL` | api | loaded at runtime from `cp.pt/fe-config.json`; the keys are not stored in this repo. If that file is unreachable, set all three keys. |
| `CP_API_MAX_RPS` | api | `0.5`: sustained calls per second to CP, shared by every tool and every user |
| `CP_API_BURST` | api | `40`: calls allowed at once before the sustained rate applies |
| `CP_API_COOLDOWN_SECONDS` | api | `600`: how long to stop calling CP after it refuses a call (a `Retry-After` header wins) |
| `CP_API_MAX_QUEUE_WAIT_MS` | api | `20000`: a call that would wait longer than this for its turn fails fast instead |
| `CP_API_URL` | mcp | `http://127.0.0.1:8787` |
| `MCP_TRANSPORT` | mcp | `stdio`; or `http` |
| `MCP_HTTP_HOST`, `MCP_HTTP_PORT` | mcp (http) | `127.0.0.1`, `8797` |
| `MCP_HTTP_TOKEN` | mcp (http) | unset; when set, `/mcp` requires `Authorization: Bearer …` |
| `MCP_PRICES` | mcp | unset; `1` makes `search_trains` answer in full, with prices |

## MCP tools

| Tool | What it does |
|---|---|
| `find_stations` | Fuzzy station search (accent-insensitive). Each result has `code`, `name`, `latitude`, `longitude` (WGS84) and `lines`. |
| `find_stations_near` | Nearest stations to a point, by straight-line (haversine) distance. Input: `latitude`, `longitude`, optional `limit` (default 5, max 20) and `max_distance_km`. Each result is a station plus `distance_km` (0.1 km). Callers must take coordinates from another tool (e.g. UNIR `find_stops`) or the user, never guess them. Coordinates come from CP's own `/stations` catalogue, so no extra data file or licence applies. |
| `list_stations` | The whole CP station catalogue in one call (~460 stations, a large result), cached 24 h. No input. Each station: `code`, `name`, `latitude`, `longitude`, `region` (usually null), `lines` (CP railway line ids) and `lineCount`, and `terminus`: the service classes (`AP`, `IC`, `IR`, `INT`, `R`, `U`, `HIST`) of trains that start or end there, with counts. CP's `/trains` lists only origin and destination, never intermediate stops, so `terminus.classes` is a lower bound of what stops at a station; it is `null` if `/trains` was unavailable. Meant for bulk consumers such as a journey planner scoring hubs, not for answering users: use `find_stations` or `find_stations_near`. |
| `search_trains` | Trains from A to B on a date (default today, from now on): times, transfers, live delay and cancellation, whether the Passe Ferroviário Verde covers the journey, and per leg `reservationRequired` (Alfa Pendular, Intercidades) and the train's whole route, `origin` and `destination` (from CP's train catalogue; for the ~30 train numbers whose catalogue rows disagree by day, such as 15501, from a train-status lookup for that train and date, cached for the rest of the day and bounded by the CP rate limiter and a 3 s deadline; `null` when unknown or when that lookup fails). Optional return date. With `MCP_PRICES=1`, prices per class too (regular and promo). Without it the answer is compact: no prices, no null values or false flags, and 8 journeys at a time (`limit`, up to 200; `latest: true` for the last of the night, which adds the next date's departures before 04:00, marked `nextDay`, and always gives `lastDeparture`; `nextDayUnchecked` if that second search failed), with `hasMore`, `nextAfter` and `lastDeparture` when there are more. |
| `get_station_board` | Live departures or arrivals at a station. |
| `get_train_status` | Where a train is: status, delay, last and next stop, every stop with estimated times, and cancelled or replaced stops. |

## REST API

```
GET    /stations?query=
GET    /stations/catalogue
GET    /stations/near?latitude=&longitude=&limit=&max_distance_km=
GET    /stations/:station/board?direction=departures|arrivals&date=&after=HH:mm&limit=
GET    /trains/:number?date=
GET    /journeys?from=&to=&date=&returnDate=&passengers=&class=1|2&services=IC,AP&after=
```

- `:station`, `from` and `to` take a station name or a CP code. If a name matches several stations, the API returns `409 STATION_AMBIGUOUS` with candidates.
- `date` takes `YYYY-MM-DD`, `today` or `tomorrow`, in Portugal local time.
- Errors look like `{error:{code,message,details}}`.

## CP quota and cool-down

On 14 December 2026 CP refused every call for 10+ minutes, twice, after about 200 calls: once in 7 seconds, once over 3 minutes. The defaults allow about 130 in any 3 minutes. CP's exact limit is not known. A single limiter in front of the API client (`packages/api/src/lib/cp-guard.ts`) queues calls to `CP_API_MAX_RPS`/`CP_API_BURST`. When CP answers 429, or 403 without a CP business code, the guard stops calling CP for the cool-down (`Retry-After` if given, else `CP_API_COOLDOWN_SECONDS`). It does the same after three gateway errors (502, 503, 504) in a row, for 1 minute at first, doubling up to `CP_API_COOLDOWN_SECONDS` while CP keeps failing; after any pause calls start again one at a time. While it lasts, and when the queue is too long, every tool fails fast with a tool error `CP_UNAVAILABLE` and details `{"retryAfterSeconds": N, "reason": "cooldown" | "rate_limited"}`. The REST API answers `503` with the same body and a `Retry-After` header. Business errors (HTTP 500 with a `SIV:` code) are not refusals. Logs carry the status, the number of seconds and the number of calls sent in the last 3 minutes only: read them after a refusal to learn the real limit.

A station's board is read from CP once per 30 seconds, from the last half hour, and shared by everyone who asks for it.

## Logging

Logs carry metadata only: error name and code, route pattern or MCP tool name, status and duration (JSON lines on stderr). Tool arguments, query strings, request bodies and error messages are never logged, because arguments can contain a user's coordinates. See `packages/api/src/lib/log.ts` and `packages/mcp/src/log.ts`.

## License

[MIT](LICENSE). "CP" and "Comboios de Portugal" are trademarks of CP – Comboios de Portugal, E.P.E., used here only to describe what this software works with.
