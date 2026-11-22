/**
 * Train status and station boards (realtime). CP only fills delay/ETA/ETD and
 * suppression fields while a train is running; otherwise they are null.
 */
import { CpApiError, type CpClient } from "../cp/client.js";
import type { CpMessage, CpStationStop, CpStationTimetable, CpSuppression, CpTrainStop, CpTrainTimetable } from "../cp/types.js";
import { notFound } from "../lib/errors.js";
import { stripHtml } from "../lib/text.js";
import { durationMinutes, lisbonNow, minutesOfDay } from "../lib/time.js";
import type { Station } from "./stations.js";

export type TrainStatus = "NOT_STARTED" | "IN_TRANSIT" | "COMPLETED" | "CANCELLED" | "UNKNOWN";

export interface StopView {
  station: { code: string; name: string };
  scheduledArrival: string | null;
  scheduledDeparture: string | null;
  estimatedArrival: string | null;
  estimatedDeparture: string | null;
  delayMinutes: number | null;
  platform: string | null;
  /** Stop is suppressed: the train won't call here (cancelled or replaced by alternative transport). */
  cancelled: boolean;
  /** CP's description of the suppression / alternative transport, when given. */
  replacement: string | null;
  passed: boolean;
}

export interface TrainView {
  trainNumber: number;
  date: string;
  service: { code: string; name: string };
  origin: { code: string; name: string } | null;
  destination: { code: string; name: string } | null;
  status: TrainStatus;
  /** Whole train cancelled (status CANCELLED or every stop suppressed). */
  cancelled: boolean;
  /** Some (not all) stops suppressed: part of the route cancelled or replaced by alternative transport. */
  partiallyCancelled: boolean;
  delayMinutes: number | null;
  lastStation: { code: string; name: string } | null;
  nextStop: { code: string; name: string; estimatedArrival: string | null } | null;
  position: { latitude: number; longitude: number } | null;
  occupancy: number | null;
  durationMinutes: number | null;
  stops: StopView[];
  notices: string[];
}

export interface BoardEntry {
  trainNumber: number;
  service: { code: string; name: string };
  origin: { code: string; name: string };
  destination: { code: string; name: string };
  scheduledTime: string | null;
  estimatedTime: string | null;
  delayMinutes: number | null;
  platform: string | null;
  cancelled: boolean;
  replacement: string | null;
  occupancy: number | null;
}

export interface BoardView {
  station: { code: string; name: string };
  date: string;
  direction: "departures" | "arrivals";
  entries: BoardEntry[];
  notices: string[];
}

const cn = (x: { code: string; designation: string }) => ({ code: x.code, name: x.designation });

export function notices(messages: CpMessage[] | null | undefined): string[] {
  const out = new Set<string>();
  for (const m of messages ?? []) if (m?.text) out.add(stripHtml(m.text));
  return [...out].filter(Boolean);
}

function suppressionText(s: CpSuppression | null): string | null {
  if (!s) return null;
  return typeof s.designation === "string" && s.designation.trim() ? s.designation.trim() : null;
}

function num(s: string | null | undefined): number | null {
  if (s == null || s === "") return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

/** CP uses "00:00" as departure at the terminus; treat it as absent there. */
function cleanTime(t: string | null, isTerminusDeparture: boolean): string | null {
  if (!t) return null;
  if (isTerminusDeparture && t === "00:00") return null;
  return t;
}

export function normalizeTrain(raw: CpTrainTimetable, date: string): TrainView {
  const stopsRaw = raw.trainStops ?? [];
  const status = (raw.status?.toUpperCase() ?? "UNKNOWN") as TrainStatus;
  const lastIdx = raw.lastStationCode ? stopsRaw.findIndex((s) => s.station.code === raw.lastStationCode) : -1;
  const allSuppressed = stopsRaw.length > 0 && stopsRaw.every((s) => s.supression != null);
  const someSuppressed = stopsRaw.some((s) => s.supression != null);
  const cancelled = status === "CANCELLED" || allSuppressed;

  const stops: StopView[] = stopsRaw.map((s: CpTrainStop, i) => ({
    station: cn(s.station),
    scheduledArrival: i === 0 ? null : s.arrival,
    scheduledDeparture: cleanTime(s.departure, i === stopsRaw.length - 1),
    estimatedArrival: i === 0 ? null : s.ETA,
    estimatedDeparture: cleanTime(s.ETD, i === stopsRaw.length - 1),
    delayMinutes: s.delay,
    platform: s.platform,
    cancelled: s.supression != null,
    replacement: suppressionText(s.supression),
    passed: status === "COMPLETED" || (lastIdx >= 0 && i <= lastIdx),
  }));

  const next = status === "IN_TRANSIT" && lastIdx >= 0 ? stops[lastIdx + 1] : status === "NOT_STARTED" ? stops[0] : undefined;
  const lat = num(raw.latitude);
  const lon = num(raw.longitude);

  return {
    trainNumber: raw.trainNumber,
    date,
    service: cn(raw.serviceCode),
    origin: stops[0]?.station ?? null,
    destination: stops.at(-1)?.station ?? null,
    status: ["NOT_STARTED", "IN_TRANSIT", "COMPLETED", "CANCELLED"].includes(status) ? status : "UNKNOWN",
    cancelled,
    partiallyCancelled: !cancelled && someSuppressed,
    delayMinutes: raw.delay,
    lastStation: lastIdx >= 0 ? stops[lastIdx]!.station : null,
    nextStop: next
      ? { ...next.station, estimatedArrival: next.estimatedArrival ?? next.scheduledArrival ?? next.scheduledDeparture }
      : null,
    position: lat != null && lon != null ? { latitude: lat, longitude: lon } : null,
    occupancy: raw.occupancy,
    durationMinutes: durationMinutes(raw.duration),
    stops,
    notices: notices(raw.messages),
  };
}

export function normalizeBoard(
  raw: CpStationTimetable,
  station: Station,
  date: string,
  direction: "departures" | "arrivals",
): BoardView {
  const dep = direction === "departures";
  const entries = (raw.stationStops ?? []).map((s: CpStationStop) => ({
    trainNumber: s.trainNumber,
    service: cn(s.trainService),
    origin: cn(s.trainOrigin),
    destination: cn(s.trainDestination),
    scheduledTime: dep ? s.departureTime : s.arrivalTime,
    estimatedTime: dep ? s.ETD : s.ETA,
    delayMinutes: s.delay,
    platform: s.platform,
    cancelled: s.supression != null,
    replacement: suppressionText(s.supression),
    occupancy: s.occupancy,
  }));
  return { station: { code: station.code, name: station.name }, date, direction, entries, notices: notices(raw.messages) };
}

export class RealtimeService {
  constructor(private readonly cp: CpClient) {}

  async train(trainNumber: number, date: string): Promise<TrainView> {
    try {
      const raw = await this.cp.travel<CpTrainTimetable>(`/trains/${trainNumber}/timetable/${date}`);
      if (!raw?.trainStops?.length) throw notFound("TRAIN_NOT_FOUND", `Train ${trainNumber} does not run on ${date}.`);
      return normalizeTrain(raw, date);
    } catch (err) {
      // CP answers 500 "SIV:SCH:01" for trains that don't exist / don't run that day.
      if (err instanceof CpApiError && (err.code === "SIV:SCH:01" || err.httpStatus === 404)) {
        throw notFound("TRAIN_NOT_FOUND", `Train ${trainNumber} not found on ${date} (it may not run that day).`);
      }
      throw err;
    }
  }

  async board(
    station: Station,
    date: string,
    direction: "departures" | "arrivals",
    opts: { after?: string; limit?: number } = {},
  ): Promise<BoardView> {
    const view = direction === "departures" ? "DEPARTURES" : "ARRIVALS";
    const qs = new URLSearchParams({ view });
    const after = opts.after ?? (date === lisbonNow().date ? lisbonNow().time : undefined);
    if (after) qs.set("start", after);
    const raw = await this.cp.travel<CpStationTimetable>(`/stations/${station.code}/timetable/${date}?${qs}`);
    const board = normalizeBoard(raw, station, date, direction);
    if (after) {
      // CP returns some trains slightly before `start`; keep those still to come (by estimate) and drop the rest.
      const cutoff = minutesOfDay(after);
      board.entries = board.entries.filter((e) => {
        const t = e.estimatedTime ?? e.scheduledTime;
        return !t || minutesOfDay(t) >= cutoff || (e.scheduledTime != null && minutesOfDay(e.scheduledTime) >= cutoff);
      });
    }
    if (opts.limit) board.entries = board.entries.slice(0, opts.limit);
    return board;
  }
}
