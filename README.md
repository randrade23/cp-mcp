# cp-mcp

An unofficial MCP server for **CP – Comboios de Portugal**. It can:

- search trains between two stations on a day, with prices
- show live departure and arrival boards
- report where a train is, how late it is and whether it's cancelled

```
agent ──MCP/stdio──▶ packages/mcp ──HTTP──▶ packages/api ──HTTPS──▶ CP API gateway (private)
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

### Env

| Var | Where | Default |
|---|---|---|
| `PORT`, `HOST` | api | `8787`, `127.0.0.1` |
| `CP_API_TOKEN` | api + mcp | unset; when set, the API requires `Authorization: Bearer …` |
| `CP_TRAVEL_API_KEY`, `CP_CONNECT_ID`, `CP_CONNECT_SECRET`, `CP_*_API_URL` | api | loaded at runtime from `cp.pt/fe-config.json`; the keys are not stored in this repo. If that file is unreachable, set all three keys. |
| `CP_API_URL` | mcp | `http://127.0.0.1:8787` |

## MCP tools

| Tool | What it does |
|---|---|
| `find_stations` | Fuzzy station search (accent-insensitive). |
| `search_trains` | Trains from A to B on a date (default today, from now on): times, transfers, live delay and cancellation, prices per class (regular and promo), and whether the Passe Ferroviário Verde covers the journey. Optional return date. |
| `get_station_board` | Live departures or arrivals at a station. |
| `get_train_status` | Where a train is: status, delay, last and next stop, every stop with estimated times, and cancelled or replaced stops. |

## REST API

```
GET    /stations?query=
GET    /stations/:station/board?direction=departures|arrivals&date=&after=HH:mm&limit=
GET    /trains/:number?date=
GET    /journeys?from=&to=&date=&returnDate=&passengers=&class=1|2&services=IC,AP&after=
```

- `:station`, `from` and `to` take a station name or a CP code. If a name matches several stations, the API returns `409 STATION_AMBIGUOUS` with candidates.
- `date` takes `YYYY-MM-DD`, `today` or `tomorrow`, in Portugal local time.
- Errors look like `{error:{code,message,details}}`.

## Status / TODO

- [x] Stations, journeys with prices, boards, train status

## License

[MIT](LICENSE). "CP" and "Comboios de Portugal" are trademarks of CP – Comboios de Portugal, E.P.E., used here only to describe what this software works with.
