import type { CpClient } from "../cp/client.js";
import type { CpBasePrice, CpJourney, CpJourneySearchRequest, CpJourneySearchResponse } from "../cp/types.js";
import { centsToEuro } from "../lib/text.js";
import { durationMinutes, lisbonNow, minutesOfDay } from "../lib/time.js";
import { notices } from "./realtime.js";
import type { Station } from "./stations.js";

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
  from: { code: string; name: string };
  to: { code: string; name: string };
  departure: string;
  arrival: string;
  estimatedDeparture: string | null;
  estimatedArrival: string | null;
  delayMinutes: number | null;
  status: string | null;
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
  notices: string[];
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

export function normalizeJourney(j: CpJourney): JourneyView {
  const legs: LegView[] = j.travelSections.map((s) => ({
    trainNumber: s.trainNumber,
    service: { code: s.serviceCode.code, name: s.serviceCode.designation },
    from: { code: s.departureStation.code, name: s.departureStation.designation },
    to: { code: s.arrivalStation.code, name: s.arrivalStation.designation },
    departure: s.departureTime,
    arrival: s.arrivalTime,
    estimatedDeparture: s.ETD,
    estimatedArrival: s.ETA,
    delayMinutes: s.delay,
    status: s.status,
    departurePlatform: s.departurePlatform,
    greenPass: greenPassCoverageForService(s.serviceCode.code),
  }));
  const sectionCancelled = j.travelSections.map(
    (s) => s.status === "CANCELLED" || (!!s.trainStops?.length && s.trainStops.every((t) => t.supression != null)),
  );
  const anySuppressed = j.travelSections.some((s) => s.trainStops?.some((t) => t.supression != null));
  const cancelled = sectionCancelled.some(Boolean);
  return {
    departure: j.departureTime,
    arrival: j.arrivalTime,
    durationMinutes: durationMinutes(j.duration),
    transfers: j.transferCount,
    services: j.services ? j.services.split("|") : legs.map((l) => l.service.code),
    saleableOnline: j.saleableOnline,
    delayMinutes: j.delay,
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
  constructor(private readonly cp: CpClient) {}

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

    return {
      from: { code: p.from.code, name: p.from.name },
      to: { code: p.to.code, name: p.to.name },
      date: p.date,
      returnDate: p.returnDate ?? null,
      passengers: p.passengers,
      outward: (raw.outwardTrip ?? []).map(normalizeJourney).filter(keep),
      return: (raw.returnTrip ?? []).map(normalizeJourney),
      notices: notices(raw.messages),
    };
  }
}
