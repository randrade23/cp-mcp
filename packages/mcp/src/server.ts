import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { ApiClient, ApiError } from "./api-client.js";
import { compactJourneys, DEFAULT_JOURNEYS, MAX_JOURNEYS, NIGHT_ENDS, withNight } from "./compact.js";

export const DATE_DESC = 'Travel date: "YYYY-MM-DD", "today" or "tomorrow" (Portugal time). Defaults to today.';
export const STATION_DESC = 'Station name (accents/case ignored, e.g. "Lisboa Oriente", "Porto Campanha", "Coimbra-B") or CP code (e.g. "94-31039").';
const TIME_DESC = 'Only show trains from this time on, "HH:mm". Defaults to now when the date is today; pass "00:00" for the whole day.';
const NOTICES_DESC = "notices: announcements such as a strike or a closure: tell the user; the trains listed may not run. textEn: the text in English, when there is one.";

function ok(data: unknown): CallToolResult {
  return { content: [{ type: "text", text: JSON.stringify(data) }] };
}

function fail(err: unknown): CallToolResult {
  if (err instanceof ApiError) {
    const details = err.details ? `\n${JSON.stringify(err.details)}` : "";
    return { isError: true, content: [{ type: "text", text: `${err.code}: ${err.message}${details}` }] };
  }
  return { isError: true, content: [{ type: "text", text: `ERROR: ${err instanceof Error ? err.message : String(err)}` }] };
}

/** Runs a tool: its result as JSON text, or a tool error for whatever it throws. */
export async function run(fn: () => Promise<unknown>): Promise<CallToolResult> {
  try {
    return ok(await fn());
  } catch (err) {
    return fail(err);
  }
}

export interface ServerOptions {
  /** search_trains answers in full, with prices, passengers and travel class, instead of compactly for a chat assistant. */
  prices?: boolean;
  /** Adds tools of another project's own. */
  extend?: (server: McpServer) => void;
  /** What the extension's tools are for, added to the server's instructions. */
  extraInstructions?: string;
}

const instructions = ({ prices, extraInstructions }: ServerOptions) =>
  "Tools for CP – Comboios de Portugal (Portuguese railways): station lookup, " +
  `${prices ? "timetables with prices" : "timetables"}, live departure boards and train position/delay/cancellation status. ` +
  `Times are Portugal local time.${extraInstructions ? ` ${extraInstructions}` : ""}`;

const dayAfter = (date: string) => new Date(Date.parse(`${date}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);

/**
 * The same search on the dates after the ones the API resolved (`found` echoes them), from midnight on. Undefined
 * when that fails: the date asked for is still answered.
 */
async function nextDate(
  api: ApiClient,
  query: Record<string, string | number | undefined>,
  found: unknown,
): Promise<unknown> {
  const { date, returnDate } = (found ?? {}) as { date?: unknown; returnDate?: unknown };
  if (typeof date !== "string") return undefined;
  try {
    return await api.get("/journeys", {
      ...query,
      date: dayAfter(date),
      returnDate: typeof returnDate === "string" ? dayAfter(returnDate) : undefined,
      after: "00:00",
    });
  } catch {
    return undefined;
  }
}

export function createServer(api: ApiClient, opts: ServerOptions = {}): McpServer {
  const prices = opts.prices ?? false;
  const server = new McpServer(
    { name: "cp-comboios", version: "0.1.0" },
    { instructions: instructions(opts) },
  );

  server.registerTool(
    "find_stations",
    {
      title: "Find stations",
      description: "Search CP stations by (partial) name; results include station coordinates. Use it to disambiguate names like \"Lisboa\" or \"Porto\" that match several stations.",
      inputSchema: {
        query: z.string().min(1).describe("Part of the station name"),
        limit: z.number().int().min(1).max(50).optional(),
      },
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    ({ query, limit }) => run(() => api.get("/stations", { query, limit })),
  );

  server.registerTool(
    "find_stations_near",
    {
      title: "Find CP stations near a location",
      description:
        "Finds the CP stations nearest to a point, sorted by straight-line (haversine) distance, not by travel time. Each result has the station code " +
        "(usable as a station id in other tools), name, latitude, longitude and distance_km. " +
        "Do NOT guess or invent coordinates and do not pass a place name: take latitude/longitude from another tool's result " +
        "(e.g. the coordinates of a bus stop from the UNIR find_stops tool) or from the user. " +
        "Use it to pick the nearest CP station to an address, town or bus stop.",
      inputSchema: {
        latitude: z.number().min(-90).max(90).describe("WGS84 latitude in decimal degrees, taken from another tool's result"),
        longitude: z.number().min(-180).max(180).describe("WGS84 longitude in decimal degrees, taken from another tool's result"),
        limit: z.number().int().min(1).max(20).optional().describe("How many stations to return (default 5, max 20)"),
        max_distance_km: z.number().positive().optional().describe("Only return stations within this straight-line distance"),
      },
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    ({ latitude, longitude, limit, max_distance_km }) =>
      run(() => api.get("/stations/near", { latitude, longitude, limit, max_distance_km })),
  );

  server.registerTool(
    "list_stations",
    {
      title: "List the whole CP station catalogue",
      description:
        "Returns CP's entire station catalogue (about 460 stations, a large result) in one call, cached for 24 h: for each station the code, name, latitude, longitude, " +
        "region (usually null), the railway line ids that pass through it (lines, lineCount) and the service classes (AP, IC, IR, INT, R, U, HIST) of trains that start or end there " +
        "(terminus; CP does not publish intermediate stops, so this is a lower bound). " +
        "Meant for bulk analysis such as scoring station connectivity, NOT for answering a user's question: use find_stations to look up a name " +
        "and find_stations_near for a place. Call it rarely.",
      inputSchema: {},
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    () => run(() => api.get("/stations/catalogue")),
  );

  server.registerTool(
    "search_trains",
    {
      title: "Search trains between two stations",
      description:
        "Lists trains/journeys from one station to another on a given day (today by default), with departure/arrival times, duration, " +
        (!prices ? "transfers and live delay or cancellation info. " : "transfers, live delay or cancellation info and ticket prices per class (regular and promo, per passenger and total). ") +
        "Also tells, per journey, whether a Passe Ferroviário Verde covers it (covered / reservation_required for IC / not_covered). " +
        (!prices
          ? "Each leg carries the train's final `destination` (what the platform sign shows, which can lie beyond the leg's from/to) and " +
            "`reservationRequired` when a seat reservation is mandatory (Alfa Pendular and Intercidades). A field that is absent is false or unknown. " +
            `Lists ${DEFAULT_JOURNEYS} journeys from \`after\` on: when there are more, hasMore is true, lastDeparture says when the day's last one leaves and ` +
            "nextAfter is the `after` that continues the list; all three are about that calendar date only. For the last train, or the " +
            "latest ones, pass latest: true: it also lists the trains leaving after midnight that night, before " +
            `${NIGHT_ENDS}, marked nextDay: true (they leave on the following date: say so), and lastDeparture is the night's last. ` +
            "nextDayUnchecked: true means those could not be checked. Between midnight and " +
            `${NIGHT_ENDS}, the current night's remaining trains are today's early ones: search without latest. `
          : "Each leg carries `reservationRequired` (true for Alfa Pendular and Intercidades: a seat reservation is mandatory) and the train's " +
            "whole route as `origin` and `destination` (the final destination the platform sign shows, which can lie beyond the leg's from/to; " +
            "null when it cannot be determined). ") +
        "Use returnDate for return-trip options. " +
        NOTICES_DESC,
      inputSchema: {
        from: z.string().describe(STATION_DESC),
        to: z.string().describe(STATION_DESC),
        date: z.string().optional().describe(DATE_DESC),
        after: z.string().optional().describe(TIME_DESC),
        returnDate: z.string().optional().describe("Optional return date, same format as date."),
        ...(prices && {
          passengers: z.number().int().min(1).max(9).optional().describe("Number of adult passengers for price totals (default 1)."),
          travelClass: z.enum(["1", "2"]).optional().describe("Only price this class (1 = Conforto/1st, 2 = Turística/2nd). Default both."),
        }),
        services: z
          .array(z.enum(["U", "R", "IR", "IC", "AP", "INT"]))
          .optional()
          .describe("Restrict to train types: U urban, R regional, IR interregional, IC Intercidades, AP Alfa Pendular, INT international."),
        ...(!prices && {
          limit: z.number().int().min(1).max(MAX_JOURNEYS).optional().describe(`Max journeys (default ${DEFAULT_JOURNEYS}).`),
          latest: z.boolean().optional().describe("true: the last journeys of that night (still from `after` on, including after midnight) instead of the first."),
        }),
      },
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    // The SDK drops arguments the schema above doesn't declare, so each mode only ever sees its own.
    (a: {
      from: string;
      to: string;
      date?: string;
      after?: string;
      returnDate?: string;
      passengers?: number;
      travelClass?: "1" | "2";
      services?: string[];
      limit?: number;
      latest?: boolean;
    }) =>
      run(async () => {
        const query = {
          from: a.from,
          to: a.to,
          date: a.date,
          after: a.after,
          returnDate: a.returnDate,
          passengers: a.passengers,
          class: a.travelClass,
          services: a.services?.join(","),
        };
        const found = await api.get("/journeys", query);
        if (prices) return found;
        const night = a.latest ? withNight(found, await nextDate(api, query, found)) : found;
        return compactJourneys(night, { limit: a.limit, latest: a.latest });
      }),
  );

  server.registerTool(
    "get_station_board",
    {
      title: "Station departures/arrivals board",
      description:
        "Live departures or arrivals board for a station: every train calling there (all services), scheduled vs estimated time, delay, " +
        "platform and whether it is cancelled, plus `reservationRequired` (true for Alfa Pendular and Intercidades). `replacement` names the alternative transport replacing a cancelled train (e.g. a bus); " +
        "null when CP only marks it suppressed ('Suprimido'). " +
        NOTICES_DESC,
      inputSchema: {
        station: z.string().describe(STATION_DESC),
        direction: z.enum(["departures", "arrivals"]).optional().describe("Default departures."),
        date: z.string().optional().describe(DATE_DESC),
        after: z.string().optional().describe(TIME_DESC),
        limit: z.number().int().min(1).max(200).optional().describe("Max entries (default 30)."),
      },
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    (a) =>
      run(() =>
        api.get(`/stations/${encodeURIComponent(a.station)}/board`, {
          direction: a.direction,
          date: a.date,
          after: a.after,
          limit: a.limit ?? 30,
        }),
      ),
  );

  server.registerTool(
    "get_train_status",
    {
      title: "Train status / where is my train",
      description:
        "Realtime status of a train by number: NOT_STARTED / IN_TRANSIT / COMPLETED / CANCELLED, current delay, last station passed, next stop, " +
        "`reservationRequired` (true for Alfa Pendular and Intercidades), and every stop with scheduled and estimated times, platform and per-stop cancellation (suppressed stop = cancelled or replaced by " +
        "alternative transport such as a bus; `replacement` names that transport, null when CP only marks the stop suppressed ('Suprimido')). " +
        "`date` is the day the train leaves its origin. Live fields only exist for the run being tracked now " +
        "(today, or last night's overnight train); for other dates `realtime` is false and only the schedule is returned. " +
        NOTICES_DESC,
      inputSchema: {
        trainNumber: z.number().int().positive().describe("Train number, e.g. 521"),
        date: z.string().optional().describe(DATE_DESC),
      },
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    ({ trainNumber, date }) => run(() => api.get(`/trains/${trainNumber}`, { date })),
  );

  opts.extend?.(server);

  return server;
}
