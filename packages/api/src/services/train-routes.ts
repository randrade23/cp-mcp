import { AppError } from "../lib/errors.js";
import { addDays, lisbonNow, lisbonToEpoch } from "../lib/time.js";
import type { RealtimeService } from "./realtime.js";
import type { StationDirectory, TrainRoute } from "./stations.js";

/** What a status lookup tells about one run of a train: its route and the stations it calls at, in order. */
interface Run {
  route: TrainRoute;
  stationCodes: string[];
}

/** A leg to find the train's route for: the train and the stations the leg boards and alights at. */
export interface LegRef {
  trainNumber: number;
  from: string;
  to: string;
}

export interface TrainRouteResolverOptions {
  /** Deadline for the status lookups of one search, all together. */
  timeoutMs?: number;
  /** How long a failed lookup is remembered. */
  failureTtlMs?: number;
  now?: () => number;
}

/** A lookup is a handful of calls at most (see the README), so it must not hold a search up for long. */
const DEFAULT_TIMEOUT_MS = 3_000;
const DEFAULT_FAILURE_TTL_MS = 5 * 60 * 1000;

/**
 * Origin and final destination of the trains in a search. Unambiguous train numbers come from CP's train catalogue
 * (cached 24 h, no extra call). A number whose catalogue rows disagree is resolved with CP's train status for that
 * number and date (the call `get_train_status` makes), cached per (number, date) until the end of that Lisbon day,
 * or for a few minutes when the lookup failed.
 *
 * Never throws and never waits longer than the timeout: whatever cannot be resolved is simply absent from the result,
 * so the legs keep `origin` and `destination` null. The lookups go through the CpClient's CpGuard like any CP call.
 */
export class TrainRouteResolver {
  private readonly cache = new Map<string, { expires: number; run: Run | null }>();
  private readonly inflight = new Map<string, Promise<Run | null>>();
  private readonly timeoutMs: number;
  private readonly failureTtlMs: number;
  private readonly now: () => number;

  constructor(
    private readonly directory: StationDirectory,
    private readonly realtime: RealtimeService,
    opts: TrainRouteResolverOptions = {},
  ) {
    this.timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.failureTtlMs = opts.failureTtlMs ?? DEFAULT_FAILURE_TTL_MS;
    this.now = opts.now ?? Date.now;
  }

  /** The routes of the legs' trains, keyed by train number, for trains running on `date` (the day they leave their origin). */
  async routes(legs: LegRef[], date: string): Promise<Map<number, TrainRoute>> {
    const out = new Map<number, TrainRoute>();
    if (legs.length === 0) return out;
    const { routes, ambiguous } = await this.directory.routes();
    const pending: { leg: LegRef; lookup: Promise<Run | null> }[] = [];
    for (const leg of legs) {
      const known = routes.get(leg.trainNumber);
      if (known) out.set(leg.trainNumber, known);
      else if (ambiguous.has(leg.trainNumber)) {
        pending.push({ leg, lookup: this.lookup(leg, date) });
      }
    }
    if (pending.length === 0) return out;

    // Lookups that miss the deadline keep running and still fill the cache; this search just does not wait for them.
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<Run | null>((resolve) => {
      timer = setTimeout(() => resolve(null), this.timeoutMs);
    });
    try {
      const results = await Promise.all(pending.map(({ lookup }) => Promise.race([lookup, deadline])));
      pending.forEach(({ leg }, i) => {
        const route = routeOf(results[i] ?? null, leg);
        if (route) out.set(leg.trainNumber, route);
      });
    } finally {
      clearTimeout(timer);
    }
    return out;
  }

  private lookup(leg: LegRef, date: string): Promise<Run | null> {
    const key = `${leg.trainNumber}|${date}`;
    const hit = this.cache.get(key);
    if (hit && hit.expires > this.now()) return Promise.resolve(hit.run);
    let flight = this.inflight.get(key);
    if (!flight) {
      flight = this.fetch(leg, date, key).finally(() => this.inflight.delete(key));
      this.inflight.set(key, flight);
    }
    return flight;
  }

  private async fetch(leg: LegRef, date: string, key: string): Promise<Run | null> {
    let run: Run | null = null;
    try {
      // The request's own abort is a backstop; the caller's deadline is what bounds the search.
      const train = await this.realtime.train(leg.trainNumber, date, this.now(), { timeoutMs: this.timeoutMs * 2 });
      if (train.origin && train.destination) {
        run = { route: { origin: train.origin, destination: train.destination }, stationCodes: train.stops.map((s) => s.station.code) };
      }
    } catch (err) {
      // TRAIN_NOT_FOUND, CP_UNAVAILABLE, upstream errors, timeouts: all leave the route unknown.
      if (!(err instanceof AppError)) console.warn(`[train-routes] status lookup failed for train ${leg.trainNumber}`);
    }
    // Hold a good answer for the rest of the day; a failure only briefly, so the next search retries.
    this.cache.set(key, { expires: run ? this.endOfDay() : this.now() + this.failureTtlMs, run });
    this.prune();
    return run;
  }

  /** The end of the Lisbon day the lookup is made on (not the train's date, which may be tomorrow). */
  private endOfDay(): number {
    const today = lisbonNow(this.now()).date;
    return lisbonToEpoch(addDays(today, 1), "00:00");
  }

  private prune(): void {
    const t = this.now();
    for (const [k, v] of this.cache) if (v.expires <= t) this.cache.delete(k);
  }
}

/**
 * The route from a run's status, if the status really describes the leg: the train must call at the leg's boarding
 * station and then at its alighting station. The leg's own stations are never used as the route, only checked.
 */
function routeOf(run: Run | null, leg: LegRef): TrainRoute | null {
  if (!run) return null;
  const board = run.stationCodes.indexOf(leg.from);
  return board >= 0 && run.stationCodes.lastIndexOf(leg.to) > board ? run.route : null;
}
