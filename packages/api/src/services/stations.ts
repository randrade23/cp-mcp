import type { CpClient } from "../cp/client.js";
import type { CpStation, CpTrain } from "../cp/types.js";
import { AppError, conflict, notFound } from "../lib/errors.js";
import { haversineKm, round1 } from "../lib/geo.js";
import { errorMeta } from "../lib/log.js";
import { normalize } from "../lib/text.js";

export interface Station {
  code: string;
  name: string;
  latitude: number | null;
  longitude: number | null;
  lines: string[];
}

const TTL_MS = 24 * 60 * 60 * 1000;
/** A catalogue built without /trains is cached only briefly, so the next call retries. */
const DEGRADED_TTL_MS = 5 * 60 * 1000;
const CODE_RE = /^\d{2}-\d+$/;

/** CP sends float32 noise (41.1845932006836); 6 decimals is ~0.1 m. */
const round6 = (n: number) => Math.round(n * 1e6) / 1e6;

function toStation(s: CpStation): Station {
  const lat = s.latitude ? Number(s.latitude) : NaN;
  const lon = s.longitude ? Number(s.longitude) : NaN;
  return {
    code: s.code,
    name: s.designation,
    latitude: Number.isFinite(lat) ? round6(lat) : null,
    longitude: Number.isFinite(lon) ? round6(lon) : null,
    lines: s.railways ?? [],
  };
}

/** Scores how well a station name matches a normalized query (0 = no match). */
export function scoreStation(name: string, q: string): number {
  const n = normalize(name);
  if (!q) return 0;
  if (n === q) return 100;
  if (n.startsWith(q + " ")) return 85;
  if (n.startsWith(q)) return 80;
  const words = n.split(" ");
  const qWords = q.split(" ");
  if (qWords.every((qw) => words.some((w) => w.startsWith(qw)))) return 60;
  if (n.includes(q)) return 50;
  return 0;
}

/** Service classes in CP's own order (fastest first), keyed by the `trainService.code` of GET /trains. */
export const SERVICE_CLASSES = ["AP", "IC", "IR", "INT", "R", "U", "HIST"] as const;
export type ServiceClass = (typeof SERVICE_CLASSES)[number];

const CLASS_BY_SERVICE_CODE: Record<string, ServiceClass> = {
  "1": "AP",
  "2": "IC",
  "3": "IR",
  "4": "R",
  "40": "R",
  "5": "U",
  "45": "U",
  "55": "U",
  "12": "INT",
  "14": "HIST",
};

export interface CatalogueStation {
  code: string;
  name: string;
  latitude: number | null;
  longitude: number | null;
  /** CP's own region label; only a handful of stations have one. */
  region: string | null;
  /** CP railway line ids that pass through the station. */
  lines: string[];
  lineCount: number;
  /**
   * Trains that START or END at this station (CP's catalogue has no intermediate stops), by service class.
   * `classes` is a lower bound of what stops here; null when the train catalogue was unavailable.
   */
  terminus: { classes: ServiceClass[]; trains: Partial<Record<ServiceClass, number>> } | null;
}

export interface StationCatalogue {
  generatedAt: string;
  count: number;
  stations: CatalogueStation[];
}

/** Distinct trains starting or ending at each station, by class. CP repeats catalogue rows, so dedupe on train+class+ends. */
export function terminusByStation(trains: CpTrain[]): Map<string, Partial<Record<ServiceClass, number>>> {
  const seen = new Set<string>();
  const out = new Map<string, Partial<Record<ServiceClass, number>>>();
  for (const t of trains) {
    const cls = CLASS_BY_SERVICE_CODE[t.trainService?.code];
    if (!cls) continue;
    const key = `${t.trainNumber}|${t.trainService.code}|${t.trainOrigin?.code}|${t.trainDestination?.code}`;
    if (seen.has(key)) continue;
    seen.add(key);
    for (const end of new Set([t.trainOrigin?.code, t.trainDestination?.code])) {
      if (!end) continue;
      const counts = out.get(end) ?? {};
      counts[cls] = (counts[cls] ?? 0) + 1;
      out.set(end, counts);
    }
  }
  return out;
}

export interface TrainRoute {
  origin: { code: string; name: string };
  destination: { code: string; name: string };
}

/** The train catalogue's routes: unambiguous numbers, and the numbers whose rows disagree (the route varies by day). */
export interface TrainRoutes {
  routes: Map<number, TrainRoute>;
  ambiguous: Set<number>;
}

/**
 * Each train number's route (origin and final destination) from CP's train catalogue. CP repeats rows; a number whose
 * rows disagree on origin or destination (the route varies by day) is left out of `routes` and listed in `ambiguous`,
 * since the catalogue has no date to tell which applies.
 */
export function routesByTrain(trains: CpTrain[]): TrainRoutes {
  const out = new Map<number, TrainRoute>();
  const ambiguous = new Set<number>();
  for (const t of trains) {
    if (!t.trainOrigin?.code || !t.trainDestination?.code) continue;
    const route: TrainRoute = {
      origin: { code: t.trainOrigin.code, name: t.trainOrigin.designation },
      destination: { code: t.trainDestination.code, name: t.trainDestination.designation },
    };
    const known = out.get(t.trainNumber);
    if (!known) out.set(t.trainNumber, route);
    else if (known.origin.code !== route.origin.code || known.destination.code !== route.destination.code) ambiguous.add(t.trainNumber);
  }
  for (const n of ambiguous) out.delete(n);
  return { routes: out, ambiguous };
}

export interface NearbyStation extends Station {
  distance_km: number;
}

/** Stations with known coordinates, nearest first by straight-line distance (ties broken by name). */
export function nearestStations(
  stations: Station[],
  latitude: number,
  longitude: number,
  opts: { limit?: number; maxDistanceKm?: number } = {},
): NearbyStation[] {
  const { limit = 5, maxDistanceKm } = opts;
  const out: { s: Station; km: number }[] = [];
  for (const s of stations) {
    if (s.latitude === null || s.longitude === null) continue;
    const km = haversineKm(latitude, longitude, s.latitude, s.longitude);
    if (maxDistanceKm === undefined || km <= maxDistanceKm) out.push({ s, km });
  }
  return out
    .sort((a, b) => a.km - b.km || a.s.name.localeCompare(b.s.name))
    .slice(0, limit)
    .map(({ s, km }) => ({ ...s, distance_km: round1(km) }));
}

export class StationDirectory {
  private catalogueCache?: { expires: number; value: StationCatalogue };
  private catalogueInflight?: Promise<StationCatalogue>;
  private routesCache?: { expires: number; value: TrainRoutes };
  private routesInflight?: Promise<TrainRoutes>;
  private regions = new Map<string, string>();
  private cache?: { at: number; stations: Station[]; byCode: Map<string, Station> };

  constructor(private readonly cp: CpClient) {}

  async all(): Promise<Station[]> {
    return (await this.load()).stations;
  }

  async byCode(code: string): Promise<Station | undefined> {
    return (await this.load()).byCode.get(code);
  }

  async search(query: string, limit = 10): Promise<Station[]> {
    const q = normalize(query);
    const stations = await this.all();
    return stations
      .map((s) => ({ s, score: scoreStation(s.name, q) }))
      .filter((x) => x.score > 0)
      .sort((a, b) => b.score - a.score || a.s.name.length - b.s.name.length || a.s.name.localeCompare(b.s.name))
      .slice(0, limit)
      .map((x) => x.s);
  }

  async nearest(latitude: number, longitude: number, opts?: { limit?: number; maxDistanceKm?: number }): Promise<NearbyStation[]> {
    return nearestStations(await this.all(), latitude, longitude, opts);
  }

  /**
   * The whole catalogue in one object: every station with coordinates, lines and the classes of trains that start or end there.
   * Cached for 24 h (5 min when /trains failed), so it costs at most two CP calls a day.
   */
  async catalogue(): Promise<StationCatalogue> {
    if (this.catalogueCache && Date.now() < this.catalogueCache.expires) return this.catalogueCache.value;
    this.catalogueInflight ??= this.buildCatalogue().finally(() => {
      this.catalogueInflight = undefined;
    });
    return this.catalogueInflight;
  }

  /**
   * Origin and final destination per train number, from CP's train catalogue: one call, cached 24 h (5 min after a
   * failure). Never throws: when the catalogue is unavailable both collections are empty and callers omit the route.
   */
  async routes(): Promise<TrainRoutes> {
    if (this.routesCache && Date.now() < this.routesCache.expires) return this.routesCache.value;
    this.routesInflight ??= this.loadRoutes().finally(() => {
      this.routesInflight = undefined;
    });
    return this.routesInflight;
  }

  private async loadRoutes(): Promise<TrainRoutes> {
    try {
      const value = routesByTrain(await this.cp.travel<CpTrain[]>("/trains"));
      this.routesCache = { expires: Date.now() + TTL_MS, value };
      return value;
    } catch (err) {
      console.warn(`[stations] train catalogue unavailable (${errorMeta(err).name}); train routes omitted`);
      const value: TrainRoutes = { routes: new Map(), ambiguous: new Set() };
      this.routesCache = { expires: Date.now() + DEGRADED_TTL_MS, value };
      return value;
    }
  }

  private async buildCatalogue(): Promise<StationCatalogue> {
    const stations = await this.all();
    let ends: Map<string, Partial<Record<ServiceClass, number>>> | undefined;
    try {
      ends = terminusByStation(await this.cp.travel<CpTrain[]>("/trains"));
    } catch (err) {
      if (err instanceof AppError) throw err; // CP_UNAVAILABLE and config errors: fail fast, typed
      console.warn(`[stations] train catalogue unavailable (${errorMeta(err).name}); terminus classes omitted`);
    }
    const value: StationCatalogue = {
      generatedAt: new Date().toISOString(),
      count: stations.length,
      stations: stations.map((s) => {
        const trains = ends?.get(s.code) ?? {};
        return {
          code: s.code,
          name: s.name,
          latitude: s.latitude,
          longitude: s.longitude,
          region: this.regions.get(s.code) ?? null,
          lines: s.lines,
          lineCount: s.lines.length,
          terminus: ends ? { classes: SERVICE_CLASSES.filter((c) => trains[c]), trains } : null,
        };
      }),
    };
    this.catalogueCache = { expires: Date.now() + (ends ? TTL_MS : DEGRADED_TTL_MS), value };
    return value;
  }

  /**
   * Resolves a station code or (fuzzy) name to exactly one station.
   * Throws 404 when nothing matches and 409 with candidates when ambiguous.
   */
  async resolve(input: string): Promise<Station> {
    const trimmed = input.trim();
    if (CODE_RE.test(trimmed)) {
      const s = await this.byCode(trimmed);
      if (s) return s;
      throw notFound("STATION_NOT_FOUND", `No station with code ${trimmed}.`);
    }
    const q = normalize(trimmed);
    const scored = (await this.all())
      .map((s) => ({ s, score: scoreStation(s.name, q) }))
      .filter((x) => x.score > 0)
      .sort((a, b) => b.score - a.score || a.s.name.length - b.s.name.length);
    const [first, second] = scored;
    if (!first) throw notFound("STATION_NOT_FOUND", `No station matches "${trimmed}". Try find_stations.`);
    // Exact name, single hit, or a clearly better hit wins. Ties (e.g. "Porto" -> Campanha / São Bento) are ambiguous.
    if (first.score === 100 || !second || (first.score > second.score && second.score < 80)) return first.s;
    const candidates = scored.filter((x) => x.score >= second.score).slice(0, 10).map((x) => x.s);
    throw conflict("STATION_AMBIGUOUS", `"${trimmed}" matches several stations; use one of the candidate names or codes.`, {
      candidates: candidates.map((c) => ({ code: c.code, name: c.name })),
    });
  }

  private async load() {
    if (this.cache && Date.now() - this.cache.at < TTL_MS) return this.cache;
    const raw = await this.cp.travel<CpStation[]>("/stations");
    this.regions = new Map(raw.filter((s) => s.region).map((s) => [s.code, s.region as string]));
    const stations = raw.map(toStation).sort((a, b) => a.name.localeCompare(b.name));
    this.cache = { at: Date.now(), stations, byCode: new Map(stations.map((s) => [s.code, s])) };
    return this.cache;
  }
}
