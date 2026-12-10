import type { CpClient } from "../cp/client.js";
import type { CpStation } from "../cp/types.js";
import { conflict, notFound } from "../lib/errors.js";
import { haversineKm, round1 } from "../lib/geo.js";
import { normalize } from "../lib/text.js";

export interface Station {
  code: string;
  name: string;
  latitude: number | null;
  longitude: number | null;
  lines: string[];
}

const TTL_MS = 24 * 60 * 60 * 1000;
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
    const stations = raw.map(toStation).sort((a, b) => a.name.localeCompare(b.name));
    this.cache = { at: Date.now(), stations, byCode: new Map(stations.map((s) => [s.code, s])) };
    return this.cache;
  }
}
