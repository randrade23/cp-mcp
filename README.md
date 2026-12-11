# cp-mcp

An unofficial MCP server for **CP – Comboios de Portugal**. It can:

- search trains between two stations on a day, with prices
- show live departure and arrival boards
- report where a train is, how late it is and whether it's cancelled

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
- With `MCP_HTTP_TOKEN` set, `/mcp` requires `Authorization: Bearer <token>` (`/healthz` stays open).
- The server shuts down gracefully on `SIGTERM`.

### Read-only mode

`MCP_READONLY=1` (works with both transports) registers only `find_stations`, `find_stations_near`, `search_trains`, `get_station_board` and `get_train_status`.

### Docker

The `Dockerfile` has two targets, both on distroless Node 22 (non-root):

| Target | Image | Port | Defaults |
|---|---|---|---|
| `api` | `ghcr.io/randrade23/cp-mcp-api` | 8787 | `HOST=0.0.0.0`; healthcheck path `/healthz` |
| `server` | `ghcr.io/randrade23/cp-mcp-server` | 8797 | `MCP_TRANSPORT=http`, `MCP_HTTP_HOST=0.0.0.0`, `MCP_READONLY=1`; needs `CP_API_URL` |

```bash
docker compose up -d --build      # api + read-only MCP server; only :8797 is published
node scripts/smoke.mjs http://localhost:8797/mcp   # asserts the read-only tool set, calls no tool
docker compose down
```

The images are built by CI and pushed to GHCR (amd64 and arm64) on pushes to `main` (`latest`, `sha-<short>`) and `v*` tags (semver). The images have no shell, so healthchecks use `node -e "fetch(...)"`. The API serves `GET /healthz` (and `/health`) without the bearer token. It loads CP's gateway config lazily on the first CP request, so the containers start and report healthy without reaching CP.

### Env

| Var | Where | Default |
|---|---|---|
| `PORT`, `HOST` | api | `8787`, `127.0.0.1` |
| `CP_API_TOKEN` | api + mcp | unset; when set, the API requires `Authorization: Bearer …` |
| `CP_TRAVEL_API_KEY`, `CP_CONNECT_ID`, `CP_CONNECT_SECRET`, `CP_*_API_URL` | api | loaded at runtime from `cp.pt/fe-config.json`; the keys are not stored in this repo. If that file is unreachable, set all three keys. |
| `CP_API_URL` | mcp | `http://127.0.0.1:8787` |
| `MCP_TRANSPORT` | mcp | `stdio`; or `http` |
| `MCP_HTTP_HOST`, `MCP_HTTP_PORT` | mcp (http) | `127.0.0.1`, `8797` |
| `MCP_HTTP_TOKEN` | mcp (http) | unset; when set, `/mcp` requires `Authorization: Bearer …` |
| `MCP_READONLY` | mcp | unset; `1` turns on read-only mode |

## MCP tools

| Tool | What it does |
|---|---|
| `find_stations` | Fuzzy station search (accent-insensitive). Each result has `code`, `name`, `latitude`, `longitude` (WGS84) and `lines`. |
| `find_stations_near` | Nearest stations to a point, by straight-line (haversine) distance. Input: `latitude`, `longitude`, optional `limit` (default 5, max 20) and `max_distance_km`. Each result is a station plus `distance_km` (0.1 km). Callers must take coordinates from another tool (e.g. UNIR `find_stops`) or the user, never guess them. Coordinates come from CP's own `/stations` catalogue, so no extra data file or licence applies. |
| `search_trains` | Trains from A to B on a date (default today, from now on): times, transfers, live delay and cancellation, prices per class (regular and promo), and whether the Passe Ferroviário Verde covers the journey. Optional return date. |
| `get_station_board` | Live departures or arrivals at a station. |
| `get_train_status` | Where a train is: status, delay, last and next stop, every stop with estimated times, and cancelled or replaced stops. |

## REST API

```
GET    /stations?query=
GET    /stations/near?latitude=&longitude=&limit=&max_distance_km=
GET    /stations/:station/board?direction=departures|arrivals&date=&after=HH:mm&limit=
GET    /trains/:number?date=
GET    /journeys?from=&to=&date=&returnDate=&passengers=&class=1|2&services=IC,AP&after=
```

- `:station`, `from` and `to` take a station name or a CP code. If a name matches several stations, the API returns `409 STATION_AMBIGUOUS` with candidates.
- `date` takes `YYYY-MM-DD`, `today` or `tomorrow`, in Portugal local time.
- Errors look like `{error:{code,message,details}}`.

## Logging

Logs carry metadata only: error name and code, route pattern or MCP tool name, status and duration (JSON lines on stderr). Tool arguments, query strings, request bodies and error messages are never logged, because arguments can contain a user's coordinates. See `packages/api/src/lib/log.ts` and `packages/mcp/src/log.ts`.

## Status / TODO

- [x] Stations, journeys with prices, boards, train status

## License

[MIT](LICENSE). "CP" and "Comboios de Portugal" are trademarks of CP – Comboios de Portugal, E.P.E., used here only to describe what this software works with.
