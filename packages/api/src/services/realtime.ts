/**
 * Train status and station boards (realtime). CP only fills delay/ETA/ETD and
 * suppression fields while a train is running; otherwise they are null.
 */
import { CpApiError, type CpClient } from "../cp/client.js";
import type { CpMessage, CpStationStop, CpStationTimetable, CpSuppression, CpTrainStop, CpTrainTimetable } from "../cp/types.js";
import { notFound } from "../lib/errors.js";
import { reservationRequired } from "../lib/service.js";
import { stripHtml } from "../lib/text.js";
import { addDays, durationMinutes, lisbonNow, minutesOfDay } from "../lib/time.js";
import type { NoticeRef } from "./notices.js";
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
  /** Alternative transport replacing the suppressed stop; null when CP only marks it suppressed ("Suprimido"). */
  replacement: string | null;
  passed: boolean;
}

export interface TrainView {
  trainNumber: number;
  date: string;
  service: { code: string; name: string };
  /** A seat reservation is required on this train (Alfa Pendular, Intercidades). */
  reservationRequired: boolean;
  origin: { code: string; name: string } | null;
  destination: { code: string; name: string } | null;
  status: TrainStatus;
  /**
   * Whether status, delays, estimated times, position and platforms are live data for this run.
   * False for any day other than the run CP is currently tracking: those fields are then null and status is
   * NOT_STARTED (future run) or UNKNOWN (past run).
   */
  realtime: boolean;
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
  notices: NoticeRef[];
}

export interface BoardEntry {
  trainNumber: number;
  service: { code: string; name: string };
  /** A seat reservation is required on this train (Alfa Pendular, Intercidades). */
  reservationRequired: boolean;
  origin: { code: string; name: string };
  destination: { code: string; name: string };
  scheduledTime: string | null;
  estimatedTime: string | null;
  delayMinutes: number | null;
  platform: string | null;
  cancelled: boolean;
  /** Alternative transport replacing the suppressed stop; null when CP only marks it suppressed ("Suprimido"). */
  replacement: string | null;
  occupancy: number | null;
}

export interface BoardView {
  station: { code: string; name: string };
  date: string;
  direction: "departures" | "arrivals";
  entries: BoardEntry[];
  notices: NoticeRef[];
}

const cn = (x: { code: string; designation: string }) => ({ code: x.code, name: x.designation });

export function notices(messages: CpMessage[] | null | undefined): NoticeRef[] {
  const out = new Set<string>();
  for (const m of messages ?? []) if (m?.text) out.add(stripHtml(m.text));
  return [...out].filter(Boolean).map((text) => ({ text }));
}

/** CP's designations that only say the stop is suppressed/cancelled: not alternative transport. */
const CANCELLED_ONLY = /^(suprimid[oa]s?|supress(ão|ao)|cancelad[oa]s?)$/i;

/**
 * Alternative transport replacing a suppressed stop, e.g. "Transbordo rodoviário"; null when CP only says
 * the stop is suppressed (a plain suppression comes with designation "Suprimido").
 */
function suppressionText(s: CpSuppression | null): string | null {
  if (!s || typeof s.designation !== "string") return null;
  const text = s.designation.trim();
  return text && !CANCELLED_ONLY.test(text.replace(/[\s.!;:,-]+$/, "")) ? text : null;
}

/** CP sends a delay of -1 on cancelled trains, sections and board rows; a negative delay is not a delay. */
export function delayOf(d: number | null | undefined): number | null {
  return d != null && d >= 0 ? d : null;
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

/** How long after its scheduled arrival an overnight train may still be running (covers heavy delays). */
const OVERNIGHT_GRACE_MINUTES = 180;

/**
 * CP's /trains/{n}/timetable/{date} returns the schedule for `date`, but its realtime fields (status, delays,
 * ETA/ETD, position, platforms) always describe the run CP is tracking now, whatever date was asked for.
 * This returns the origin date of that run: today, or yesterday while an overnight train that left yesterday
 * may still be on its way.
 */
export function liveRunDate(raw: CpTrainTimetable, now: number = Date.now()): string {
  const { date: today, time } = lisbonNow(now);
  const stops = raw.trainStops ?? [];
  const dep = stops[0]?.departure;
  const arr = stops.at(-1)?.arrival;
  const overnight = dep && arr && minutesOfDay(arr) < minutesOfDay(dep);
  if (overnight && minutesOfDay(time) <= minutesOfDay(arr) + OVERNIGHT_GRACE_MINUTES) return addDays(today, -1);
  return today;
}

/** Drops CP's realtime fields, which belong to another run of the train. Suppressions and notices are kept. */
export function withoutRealtime(raw: CpTrainTimetable, status: "NOT_STARTED" | "UNKNOWN"): CpTrainTimetable {
  return {
    ...raw,
    status,
    delay: null,
    lastStationCode: null,
    latitude: null,
    longitude: null,
    occupancy: null,
    trainStops: (raw.trainStops ?? []).map((s) => ({ ...s, ETA: null, ETD: null, delay: null, platform: null })),
  };
}

export function normalizeTrain(raw: CpTrainTimetable, date: string, realtime = true): TrainView {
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
    delayMinutes: delayOf(s.delay),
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
    reservationRequired: reservationRequired(raw.serviceCode?.code),
    origin: stops[0]?.station ?? null,
    destination: stops.at(-1)?.station ?? null,
    status: ["NOT_STARTED", "IN_TRANSIT", "COMPLETED", "CANCELLED"].includes(status) ? status : "UNKNOWN",
    realtime,
    cancelled,
    partiallyCancelled: !cancelled && someSuppressed,
    delayMinutes: delayOf(raw.delay),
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
    reservationRequired: reservationRequired(s.trainService?.code),
    origin: cn(s.trainOrigin),
    destination: cn(s.trainDestination),
    scheduledTime: dep ? s.departureTime : s.arrivalTime,
    estimatedTime: dep ? s.ETD : s.ETA,
    delayMinutes: delayOf(s.delay),
    platform: s.platform,
    cancelled: s.supression != null,
    replacement: suppressionText(s.supression),
    occupancy: s.occupancy,
  }));
  return { station: { code: station.code, name: station.name }, date, direction, entries, notices: notices(raw.messages) };
}

/** How long one reading of a station's board answers everybody who asks for it. */
export const BOARD_TTL_MS = 30_000;

/** CP is asked from the last half hour, so that questions a few minutes apart are the same call; `board` cuts the rest. */
const halfHour = (time: string) => `${time.slice(0, 2)}:${time.slice(3) < "30" ? "00" : "30"}`;

export class RealtimeService {
  private readonly boards = new Map<string, { expires: number; raw: Promise<CpStationTimetable> }>();

  constructor(
    private readonly cp: CpClient,
    private readonly now: () => number = Date.now,
  ) {}

  /** CP's board, shared for BOARD_TTL_MS with whoever asks for the same one, also while it is being read. */
  private rawBoard(path: string): Promise<CpStationTimetable> {
    const t = this.now();
    for (const [k, b] of this.boards) if (b.expires <= t) this.boards.delete(k);
    const held = this.boards.get(path);
    if (held) return held.raw;
    const raw = this.cp.travel<CpStationTimetable>(path);
    const entry = { expires: t + BOARD_TTL_MS, raw };
    this.boards.set(path, entry);
    raw.catch(() => {
      if (this.boards.get(path) === entry) this.boards.delete(path);
    });
    return raw;
  }

  async train(trainNumber: number, date: string, now: number = Date.now(), opts: { timeoutMs?: number } = {}): Promise<TrainView> {
    try {
      const raw = await this.cp.travel<CpTrainTimetable>(`/trains/${trainNumber}/timetable/${date}`, opts);
      if (!raw?.trainStops?.length) throw notFound("TRAIN_NOT_FOUND", `Train ${trainNumber} does not run on ${date}.`);
      const live = liveRunDate(raw, now);
      if (date === live) return normalizeTrain(raw, date);
      return normalizeTrain(withoutRealtime(raw, date > live ? "NOT_STARTED" : "UNKNOWN"), date, false);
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
    const here = lisbonNow(this.now());
    const after = opts.after ?? (date === here.date ? here.time : undefined);
    if (after) qs.set("start", halfHour(after));
    const raw = await this.rawBoard(`/stations/${station.code}/timetable/${date}?${qs}`);
    const board = normalizeBoard(raw, station, date, direction);
    if (after) {
      // CP is asked from before `after`, and returns some trains before that; keep those still to come (by estimate) and drop the rest.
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
