/**
 * The compact journey search, for the read-only server: its reader is a language model, which pays for every character. Leaves out prices, null values and false flags, and lists a few journeys at a
 * time (`limit`), saying when there are more. The full server answers with everything the REST API returns.
 */

export const DEFAULT_JOURNEYS = 8;
export const MAX_JOURNEYS = 200;

type Json = Record<string, unknown>;

/** Price details of a journey, its `services` (the legs say them) and, of a leg, the route's start. */
const JOURNEY_DROPPED = new Set(["prices", "saleableOnline", "bikesAllowed", "wheelchairAccessible", "services"]);
/** A leg's `greenPass` is summed up by the journey's; `origin` is where the train started, not where it is boarded. */
const LEG_DROPPED = new Set(["greenPass", "origin"]);
const FLAGS = new Set(["cancelled", "partiallyCancelled", "reservationRequired"]);

const isObject = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);
const list = (v: unknown): Json[] => (Array.isArray(v) ? v.filter(isObject) : []);

/** Without the dropped keys, nulls and false flags. */
function trim(o: Json, dropped: ReadonlySet<string>): Json {
  return Object.fromEntries(
    Object.entries(o).filter(([k, v]) => !dropped.has(k) && v !== null && !(v === false && FLAGS.has(k))),
  );
}

const journey = (j: Json): Json => ({
  ...trim(j, JOURNEY_DROPPED),
  legs: list(j.legs).map((l) => trim(l, LEG_DROPPED)),
});

const departureOf = (j: Json | undefined) => (typeof j?.departure === "string" ? j.departure : undefined);

interface Cut {
  rows: Json[];
  /** Journeys left out. */
  omitted: number;
}

/** The first `limit` journeys (`latest`: the last), with any that leave at the same time as the last one kept. */
function cut(all: Json[], limit: number, latest: boolean): Cut {
  const ordered = latest ? [...all].reverse() : all;
  let end = Math.min(limit, ordered.length);
  while (end > 0 && end < ordered.length && departureOf(ordered[end]) === departureOf(ordered[end - 1])) end++;
  const kept = ordered.slice(0, end);
  return { rows: latest ? kept.reverse() : kept, omitted: all.length - end };
}

export interface CompactOptions {
  limit?: number;
  /** The last journeys of the list instead of the first. */
  latest?: boolean;
}

/** The API's journey search (`GET /journeys`) as the read-only server answers it. */
export function compactJourneys(search: unknown, { limit = DEFAULT_JOURNEYS, latest = false }: CompactOptions = {}): unknown {
  if (!isObject(search) || !Array.isArray(search.outward)) return search;
  const outward = list(search.outward);
  const back = list(search.return);
  const out = cut(outward, limit, latest);
  const ret = cut(back, limit, latest);

  const { from, to, date, returnDate, notices } = search;
  const result: Json = { from, to, date, ...(returnDate ? { returnDate } : {}) };
  if (out.omitted > 0 || ret.omitted > 0) {
    result.hasMore = true;
    if (out.omitted > 0 && !latest) {
      const next = departureOf(outward[out.rows.length]);
      // A list that runs past midnight has no `after` for what follows: "00:10" would ask for the whole day.
      if (next !== undefined && next > (departureOf(out.rows.at(-1)) ?? "")) result.nextAfter = next;
      result.lastDeparture = departureOf(outward.at(-1));
    }
  }
  result.outward = out.rows.map(journey);
  if (back.length > 0) result.return = ret.rows.map(journey);
  if (Array.isArray(notices) && notices.length > 0) result.notices = notices;
  return result;
}
