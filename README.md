# cp-mcp

An unofficial MCP server for **CP – Comboios de Portugal**, Portugal's national railway.

An AI assistant can't tell you whether your train is late unless something gives it live data. This server looks up trains, station boards and delays across CP's network, so the assistant can answer from what CP is reporting now.

You can ask things like:

- "What trains go from Porto Campanhã to Lisboa Oriente tomorrow morning?"
- "What are the next departures from Aveiro?"
- "Where is train 15501, and how late is it?"
- "What's the last train from Braga to Porto tonight?"

**What it does well**

- Finds trains between any two CP stations, including journeys with changes.
- Shows delays and cancellations, and where a train is now.
- Tells you whether the Passe Ferroviário Verde covers a journey, and which trains need a reserved seat.

**What it doesn't do**

- Tickets. It only looks things up.
- Street addresses and landmarks. It takes a station name or code, and can find the stations nearest to a set of coordinates.
- Heavy use. CP limits how many requests it accepts, so the server slows down or pauses when there are too many.
- Other operators. See [stcp-mcp](https://github.com/randrade23/stcp-mcp) for STCP, [unir-mcp](https://github.com/randrade23/unir-mcp) for UNIR and [metroporto-mcp](https://github.com/randrade23/metroporto-mcp) for Metro do Porto.
- Hosting. You run it on your own computer or server.

> [!WARNING]
> **This project is unofficial.** It is not affiliated with or endorsed by CP – Comboios de Portugal. It comes as is, without warranty.

## How it works

The MCP server gives your assistant the tools. A custom-built API behind it fetches the data, applies the rules and keeps the number of requests to CP down. The same question on the same data always gets the same answer, and the model doesn't spend tokens sorting through raw data.

The [wiki](https://github.com/randrade23/cp-mcp/wiki) has the architecture, every setting and the details of each tool.

## Run

For an MCP client that supports stdio, use Node.js 22 or later and configure `npx -y @randrade23/cp-mcp` as the command. This starts the server with its bundled API.

### Docker

To run the HTTP setup below, you need Git and [Docker](https://docs.docker.com/get-started/get-docker/).

```bash
git clone https://github.com/randrade23/cp-mcp
cd cp-mcp
docker compose up -d --build
```

The MCP server is now at `http://localhost:8797/mcp`. To stop it, run `docker compose down`.

You can also [run it with Node](https://github.com/randrade23/cp-mcp/wiki/Running-and-configuration), without Docker.

## Connect your assistant

**Claude Code**

```bash
claude mcp add --transport http cp http://localhost:8797/mcp
```

**Codex**

```bash
codex mcp add cp --url http://localhost:8797/mcp
```

**Cursor**, in `~/.cursor/mcp.json`:

```json
{
  "mcpServers": {
    "cp": { "url": "http://localhost:8797/mcp" }
  }
}
```

**Claude Desktop** starts the MCP server itself, so it needs [the Node setup](https://github.com/randrade23/cp-mcp/wiki/Running-and-configuration#claude-desktop).

For any other assistant that supports MCP over HTTP, use the same address.

## Tools

All the tools only read data.

| Tool | What it does |
|---|---|
| `find_stations` | Finds stations by name, with or without accents. |
| `find_stations_near` | Finds the nearest stations to a point. |
| `list_stations` | Lists every CP station, for apps that need them all. |
| `search_trains` | Finds trains between two stations on a day, with changes, delays and cancellations. Prices are [optional](https://github.com/randrade23/cp-mcp/wiki/Running-and-configuration#prices). |
| `get_station_board` | Lists live departures or arrivals at a station. |
| `get_train_status` | Shows where a train is, how late it is and its stops. |

## Data sources

Stations, timetables, prices, delays and train positions come live from the same API that [cp.pt](https://www.cp.pt/) uses. CP doesn't publish documentation for it, so it can change without notice.

Service notices are CP's own messages, plus a few that we add by hand.

**EU open data rules.** [Regulation (EU) 2017/1926](https://eur-lex.europa.eu/eli/reg_del/2017/1926/oj/eng), [updated in 2024](https://eur-lex.europa.eu/eli/reg_del/2024/490/oj/eng), requires transport operators to share timetables and fares, and in stages live delays and cancellations, for others to reuse. Licence terms may restrict that reuse as little as possible. In Portugal, this data is shared through the [National Access Point](https://nap-portugal.imt-ip.pt/nap/home). This server reads CP's data from cp.pt's API, not through the access point.

## Licence

The code is under the [MIT licence](LICENSE), which doesn't cover CP's data. "CP" and "Comboios de Portugal" are trademarks of CP – Comboios de Portugal, E.P.E., used here only to say what this software works with.
