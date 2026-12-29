import type { CpClient } from "../cp/client.js";
import type { CpBasePrice, CpJourney, CpJourneySearchRequest, CpJourneySearchResponse, CpTravelSection } from "../cp/types.js";
import { reservationRequired } from "../lib/service.js";
import { centsToEuro } from "../lib/text.js";
import { addMinutes, durationMinutes, lisbonNow, minutesOfDay } from "../lib/time.js";
import type { NoticeRef } from "./notices.js";
import { delayOf, notices } from "./realtime.js";
import type { Station, TrainRoute } from "./stations.js";
import type { LegRef } from "./train-routes.js";

/** How a Passe Ferroviário Verde (green rail pass) holder can use a train / journey. */
export type GreenPassCoverage =
  /** Regional, InterRegional, urban: just board with the pass. */
  | "covered"
  /** Intercidades: free, but a seat reservation (a €0 ticket) is mandatory, 2nd class, within 24h of departure from the train's origin. */
  | "reservation_required"
  /** Alfa Pendular, international, historic, IC-E...: pass not valid. */
  | "not_covered";

const COVERED = new Set(["R", "IR", "U", "UR"]);

export function greenPassCoverageForService(code: string): GreenPassCoverage {
  const c = code.toUpperCase();
  if (c === "IC") return "reservation_required";
  if (COVERED.has(c)) return "covered";
  return "not_covered";
}

export function combineCoverage(list: GreenPassCoverage[]): GreenPassCoverage {
  if (list.includes("not_covered") || list.length === 0) return "not_covered";
  if (list.includes("reservation_required")) return "reservation_required";
  return "covered";
}

export interface PriceView {
  travelClass: 1 | 2;
  perPassenger: number;
  total: number;
  promoPerPassenger: number | null;
  promoTotal: number | null;
  currency: "EUR";
}

export interface LegView {
  trainNumber: number;
  service: { code: string; name: string };
  /** A seat reservation is required on this train (Alfa Pendular, Intercidades). */
  reservationRequired: boolean;
  /**
   * The train's whole route: where it starts and its final destination (what the platform sign shows), which can lie
   * beyond this leg's `from`/`to`. Null when CP's train catalogue does not give it (unknown or ambiguous number, or unavailable).
   */
  origin: { code: string; name: string } | null;
  destination: { code: string; name: string } | null;
  from: { code: string; name: string };
  to: { code: string; name: string };
  departure: string;
  arrival: string;
  /** Live estimate for this leg's own departure from `from`; null when there is none or the leg is cancelled. */
  estimatedDeparture: string | null;
  /** Live estimate for this leg's own arrival at `to`; null when there is none or the leg is cancelled. */
  estimatedArrival: string | null;
  delayMinutes: number | null;
  status: string | null;
  /** This leg's train is cancelled (or replaced by alternative transport) on this leg. */
  cancelled: boolean;
  departurePlatform: string | null;
  greenPass: GreenPassCoverage;
}

export interface JourneyView {
  departure: string;
  arrival: string;
  durationMinutes: number | null;
  transfers: number;
  services: string[];
  saleableOnline: boolean;
  delayMinutes: number | null;
  cancelled: boolean;
  partiallyCancelled: boolean;
  bikesAllowed: boolean | null;
  wheelchairAccessible: boolean | null;
  prices: PriceView[];
  greenPass: GreenPassCoverage;
  legs: LegView[];
}

export interface JourneySearchView {
  from: { code: string; name: string };
  to: { code: string; name: string };
  date: string;
  returnDate: string | null;
  passengers: number;
  outward: JourneyView[];
  return: JourneyView[];
  notices: NoticeRef[];
}

export function normalizePrices(prices: CpBasePrice[] | null | undefined): PriceView[] {
  const byClass = new Map<number, Map<number, number>>();
  for (const p of prices ?? []) {
    const m = byClass.get(p.travelClass) ?? new Map<number, number>();
    m.set(p.priceType, p.centsValue);
    byClass.set(p.travelClass, m);
  }
  const out: PriceView[] = [];
  for (const [cls, m] of [...byClass.entries()].sort((a, b) => a[0] - b[0])) {
    const unit = m.get(1);
    const total = m.get(100) ?? unit;
    if (unit == null || total == null || (cls !== 1 && cls !== 2)) continue;
    const promoUnit = m.get(4);
    const promoTotal = m.get(104) ?? promoUnit;
    out.push({
      travelClass: cls,
      perPassenger: centsToEuro(unit),
      total: centsToEuro(total),
      promoPerPassenger: promoUnit != null ? centsToEuro(promoUnit) : null,
      promoTotal: promoTotal != null && promoUnit != null ? centsToEuro(promoTotal) : null,
      currency: "EUR",
    });
  }
  return out;
}

/** A leg is cancelled when CP says so, sends delay -1, or suppresses every one of its stops. */
function sectionCancelled(s: CpTravelSection): boolean {
  return (
    s.status === "CANCELLED" ||
    s.delay === -1 ||
    (!!s.trainStops?.length && s.trainStops.every((t) => t.supression != null))
  );
}

/**
 * The live times of one leg (travel section) of a journey with `legCount` legs, from the leg's own data.
 *
 * CP's section-level ETD/ETA are not always the section's own: on multi-leg journeys CP often fills them with the
 * whole journey's estimated departure and arrival (e.g. leg 1 Rio Tinto 19:21 → Porto Campanhã 19:30 came with
 * ETA 20:43, the journey's arrival in Aveiro; leg 2 Porto Campanhã 19:50 → Aveiro came with ETD 19:40, the
 * journey's departure from Contumil). So, in order of preference:
 * 1. the ETD/ETA of the leg's own boarding and alighting stops in `trainStops`;
 * 2. the section ETD only on the first leg and the section ETA only on the last leg, where the journey's and the
 *    leg's times coincide (a single-leg journey keeps both);
 * 3. the leg's timetable time moved by the boarding/alighting stop's delay, else by the section's delay.
 * A cancelled leg has no estimates.
 */
function legLive(
  s: CpTravelSection,
  index: number,
  legCount: number,
): { estimatedDeparture: string | null; estimatedArrival: string | null } {
  if (sectionCancelled(s)) return { estimatedDeparture: null, estimatedArrival: null };
  const stops = s.trainStops ?? [];
  const bi = stops.findIndex((t) => t.station.code === s.departureStation.code);
  let ai = -1;
  for (let i = stops.length - 1; i > bi; i--) {
    if (stops[i]!.station.code === s.arrivalStation.code) {
      ai = i;
      break;
    }
  }
  const board = bi >= 0 ? stops[bi] : undefined;
  const alight = ai >= 0 ? stops[ai] : undefined;
  const sectionDelay = delayOf(s.delay);
  const moved = (time: string, stopDelay: number | null | undefined) => {
    const d = delayOf(stopDelay) ?? sectionDelay;
    return d == null ? null : addMinutes(time, d);
  };
  return {
    estimatedDeparture: board?.ETD || (index === 0 ? s.ETD : null) || moved(s.departureTime, board?.delay),
    estimatedArrival: alight?.ETA || (index === legCount - 1 ? s.ETA : null) || moved(s.arrivalTime, alight?.delay),
  };
}

export function normalizeJourney(j: CpJourney, routes?: ReadonlyMap<number, TrainRoute>): JourneyView {
  const sections = j.travelSections;
  const legs: LegView[] = sections.map((s, i) => ({
    trainNumber: s.trainNumber,
    service: { code: s.serviceCode.code, name: s.serviceCode.designation },
    reservationRequired: reservationRequired(s.serviceCode.code),
    origin: routes?.get(s.trainNumber)?.origin ?? null,
    destination: routes?.get(s.trainNumber)?.destination ?? null,
    from: { code: s.departureStation.code, name: s.departureStation.designation },
    to: { code: s.arrivalStation.code, name: s.arrivalStation.designation },
    departure: s.departureTime,
    arrival: s.arrivalTime,
    ...legLive(s, i, sections.length),
    delayMinutes: delayOf(s.delay),
    status: s.status ?? null,
    cancelled: sectionCancelled(s),
    departurePlatform: s.departurePlatform ?? null,
    greenPass: greenPassCoverageForService(s.serviceCode.code),
  }));
  const anySuppressed = sections.some((s) => s.trainStops?.some((t) => t.supression != null));
  const cancelled = legs.some((l) => l.cancelled);
  return {
    departure: j.departureTime,
    arrival: j.arrivalTime,
    durationMinutes: durationMinutes(j.duration),
    transfers: j.transferCount,
    services: j.services ? j.services.split("|") : legs.map((l) => l.service.code),
    saleableOnline: j.saleableOnline,
    delayMinutes: delayOf(j.delay),
    cancelled,
    partiallyCancelled: !cancelled && anySuppressed,
    bikesAllowed: j.bike == null ? null : j.bike > 0,
    wheelchairAccessible: j.mobility == null ? null : j.mobility > 0,
    prices: normalizePrices(j.basePrices),
    greenPass: combineCoverage(legs.map((l) => l.greenPass)),
    legs,
  };
}

export interface JourneySearchParams {
  from: Station;
  to: Station;
  date: string;
  returnDate?: string;
  passengers: number;
  travelClass?: 1 | 2;
  /** Service codes to restrict to: U, R, IR, IC, AP, INT. */
  services?: string[];
  /** Only journeys departing at/after HH:mm. Defaults to "now" when date is today. */
  after?: string;
  lang?: "PT" | "EN";
}

export class JourneyService {
  constructor(
    private readonly cp: CpClient,
    /** Train routes for the legs of a trip on a date (see TrainRouteResolver); legs carry no origin/destination without it. */
    private readonly routes?: (legs: LegRef[], date: string) => Promise<ReadonlyMap<number, TrainRoute>>,
  ) {}

  async search(p: JourneySearchParams): Promise<JourneySearchView> {
    const wholeDay = { startTime: "00:00", endTime: "23:59", limitType: 0 };
    const body: CpJourneySearchRequest = {
      departureStationCode: p.from.code,
      arrivalStationCode: p.to.code,
      travelDate: p.date,
      returnDate: p.returnDate ?? null,
      classes: p.travelClass ? [p.travelClass] : [1, 2],
      configID: 200,
      lang: p.lang ?? "EN",
      quantities: [{ quantity: p.passengers, type: 1 }],
      searchType: 3,
      services: p.services ?? [],
      timeLimit: wholeDay,
      returnTimeLimit: wholeDay,
      saleableOnly: false,
      username: "sivNetticket",
    };
    const raw = await this.cp.travel<CpJourneySearchResponse>("/journeys", { method: "POST", body });

    const after = p.after ?? (p.date === lisbonNow().date ? lisbonNow().time : undefined);
    const keep = (j: JourneyView) => !after || minutesOfDay(j.departure) >= minutesOfDay(after);

    const outward = (raw.outwardTrip ?? []).filter((j) => !after || minutesOfDay(j.departureTime) >= minutesOfDay(after));
    const back = raw.returnTrip ?? [];
    const [outRoutes, backRoutes] = await Promise.all([this.routesOf(outward, p.date), this.routesOf(back, p.returnDate)]);
    return {
      from: { code: p.from.code, name: p.from.name },
      to: { code: p.to.code, name: p.to.name },
      date: p.date,
      returnDate: p.returnDate ?? null,
      passengers: p.passengers,
      outward: (raw.outwardTrip ?? []).map((j) => normalizeJourney(j, outRoutes)).filter(keep),
      return: back.map((j) => normalizeJourney(j, backRoutes)),
      notices: notices(raw.messages),
    };
  }

  /** Never throws: a failed lookup leaves the legs' route null. */
  private async routesOf(trips: CpJourney[], date: string | undefined): Promise<ReadonlyMap<number, TrainRoute> | undefined> {
    if (!this.routes || !date || trips.length === 0) return undefined;
    const legs = trips.flatMap((j) =>
      j.travelSections.map((s) => ({ trainNumber: s.trainNumber, from: s.departureStation.code, to: s.arrivalStation.code })),
    );
    return this.routes(legs, date).catch(() => undefined);
  }
}
