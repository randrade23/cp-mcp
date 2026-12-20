import { describe, expect, it } from "vitest";
import type { CpStationTimetable } from "../src/cp/types.js";
import { parseEuro, stripHtml } from "../src/lib/text.js";
import { addDays, durationMinutes, lisbonNow, lisbonToEpoch, resolveDate } from "../src/lib/time.js";
import { greenPassCoverageForService, normalizeJourney, normalizePrices } from "../src/services/journeys.js";
import { normalizeBoard, normalizeTrain } from "../src/services/realtime.js";
import { scoreStation } from "../src/services/stations.js";
import { normalize } from "../src/lib/text.js";
import { board, returnSearch, runningTrain } from "./made-up.js";


describe("time", () => {
  it("converts Lisbon wall clock to epoch across DST", () => {
    expect(new Date(lisbonToEpoch("2026-11-18", "22:31")).toISOString()).toBe("2026-11-18T22:31:00.000Z"); // WET = UTC
    expect(new Date(lisbonToEpoch("2026-07-01", "10:00")).toISOString()).toBe("2026-07-01T09:00:00.000Z"); // WEST = UTC+1
  });
  it("resolves relative dates", () => {
    const now = Date.parse("2026-11-18T23:30:00Z");
    expect(lisbonNow(now)).toEqual({ date: "2026-11-18", time: "23:30" });
    expect(resolveDate("tomorrow", now)).toBe("2026-11-19");
    expect(resolveDate(undefined, now)).toBe("2026-11-18");
    expect(() => resolveDate("2026-02-30", now)).toThrow();
    expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
  });
  it("parses durations", () => {
    expect(durationMinutes("03h04")).toBe(184);
    expect(durationMinutes(null)).toBeNull();
  });
});

describe("text", () => {
  it("strips CP notice html", () => {
    expect(stripHtml("<p>Regional 3401 - alteração&nbsp; Consulte Avisos.</p>")).toBe("Regional 3401 - alteração Consulte Avisos.");
  });
  it("parses euro strings", () => {
    expect(parseEuro("€ 28,05")).toBe(28.05);
    expect(parseEuro("€ 0,00")).toBe(0);
    expect(parseEuro("€ 1.234,50")).toBe(1234.5);
  });
});

describe("stations", () => {
  it("scores exact > prefix > token > substring", () => {
    const q = normalize("porto");
    expect(scoreStation("Porto", q)).toBe(100);
    expect(scoreStation("Porto Campanha", q)).toBe(85);
    expect(scoreStation("Lisboa Santa Apolónia", normalize("santa apolonia"))).toBe(60);
    expect(scoreStation("Aveiro", q)).toBe(0);
  });
});

describe("train status", () => {
  const raw = runningTrain();
  const t = normalizeTrain(raw, "2026-11-18");

  it("exposes realtime position and delay", () => {
    expect(t.status).toBe("IN_TRANSIT");
    expect(t.delayMinutes).toBe(15);
    expect(t.service.code).toBe("IC");
    expect(t.lastStation?.code).toBe("90-200");
    expect(t.nextStop?.name).toBe("Vila Serena");
    expect(t.cancelled).toBe(false);
  });

  it("marks passed stops and cleans terminus times", () => {
    const iLast = t.stops.findIndex((s) => s.station.code === "90-200");
    expect(t.stops.slice(0, iLast + 1).every((s) => s.passed)).toBe(true);
    expect(t.stops.slice(iLast + 1).some((s) => s.passed)).toBe(false);
    expect(t.stops[0]!.scheduledArrival).toBeNull();
    expect(t.stops.at(-1)!.scheduledDeparture).toBeNull();
  });

  it("detects cancellation via suppressed stops", () => {
    const sup = { ...raw, status: "NOT_STARTED", trainStops: raw.trainStops.map((s) => ({ ...s, supression: { code: "AUTOCARRO", designation: "Transbordo rodoviário" } })) };
    const c = normalizeTrain(sup, "2026-11-18");
    expect(c.cancelled).toBe(true);
    expect(c.stops[0]!.replacement).toBe("Transbordo rodoviário");

    const partial = { ...raw, trainStops: raw.trainStops.map((s, i) => (i > 8 ? { ...s, supression: {} } : s)) };
    const p = normalizeTrain(partial, "2026-11-18");
    expect(p.cancelled).toBe(false);
    expect(p.partiallyCancelled).toBe(true);
  });

  it("does not report a plain suppression ('Suprimido') as a replacement", () => {
    const sup = {
      ...raw,
      status: "CANCELLED",
      delay: -1,
      trainStops: raw.trainStops.map((s) => ({ ...s, delay: -1, supression: { designation: "Suprimido" } })),
    };
    const c = normalizeTrain(sup, "2026-12-18");
    expect(c.cancelled).toBe(true);
    expect(c.delayMinutes).toBeNull();
    expect(c.stops[0]).toMatchObject({ cancelled: true, replacement: null, delayMinutes: null });
    for (const designation of [" suprimido ", "Suprimida.", "Supressão", "Cancelado", ""]) {
      const one = { ...raw, trainStops: raw.trainStops.map((s, i) => (i === 3 ? { ...s, supression: { designation } } : s)) };
      expect(normalizeTrain(one, "2026-12-18").stops[3], designation).toMatchObject({ cancelled: true, replacement: null });
    }
  });
});

describe("station board", () => {
  it("maps departures with delays", () => {
    const raw = board();
    const b = normalizeBoard(raw, { code: "90-180", name: "Campo Verde", latitude: null, longitude: null, lines: [] }, "2026-11-18", "departures");
    const ic702 = b.entries.find((e) => e.trainNumber === 702)!;
    expect(ic702).toMatchObject({ scheduledTime: "22:36", estimatedTime: "22:51", delayMinutes: 15, cancelled: false, replacement: null });
  });

  it("tells a plain cancellation from alternative transport", () => {
    // Porto Campanhã board, 2026-12-18 18:27: urbano 15748 to Aveiro came with supression.designation "Suprimido" and delay -1.
    const row = {
      trainNumber: 15748,
      trainService: { code: "U", designation: "Urbano" },
      trainOrigin: { code: "94-2006", designation: "Porto Campanhã" },
      trainDestination: { code: "94-38000", designation: "Aveiro" },
      arrivalTime: null,
      departureTime: "18:40",
      platform: "6",
      delay: -1,
      occupancy: null,
      supression: { designation: "Suprimido" },
      ETA: null,
      ETD: null,
    };
    const raw: CpStationTimetable = {
      stationStops: [row, { ...row, trainNumber: 15750, delay: 0, supression: { code: "AUTOCARRO", designation: "Transbordo rodoviário" } }],
      messages: [],
    };
    const b = normalizeBoard(raw, { code: "94-2006", name: "Porto Campanhã", latitude: null, longitude: null, lines: [] }, "2026-12-18", "departures");
    expect(b.entries[0]).toMatchObject({ trainNumber: 15748, scheduledTime: "18:40", delayMinutes: null, cancelled: true, replacement: null });
    expect(b.entries[1]).toMatchObject({ trainNumber: 15750, delayMinutes: 0, cancelled: true, replacement: "Transbordo rodoviário" });
  });
});

describe("journeys", () => {
  const raw = returnSearch();

  it("normalizes prices per class (2 passengers)", () => {
    const j = normalizeJourney(raw.outwardTrip![0]!);
    expect(j.legs[0]!.trainNumber).toBe(701);
    expect(j.prices).toEqual([
      { travelClass: 1, perPassenger: 31.25, total: 62.5, promoPerPassenger: null, promoTotal: null, currency: "EUR" },
      { travelClass: 2, perPassenger: 20.5, total: 41, promoPerPassenger: null, promoTotal: null, currency: "EUR" },
    ]);
    expect(j.greenPass).toBe("reservation_required");
  });

  it("captures promo prices", () => {
    const prices = normalizePrices(raw.returnTrip![0]!.basePrices);
    expect(prices.find((p) => p.travelClass === 2)).toMatchObject({ perPassenger: 30.1, promoPerPassenger: 12.5, promoTotal: 25 });
  });

  it("knows green pass coverage per service", () => {
    expect(greenPassCoverageForService("AP")).toBe("not_covered");
    expect(greenPassCoverageForService("R")).toBe("covered");
    expect(greenPassCoverageForService("IC")).toBe("reservation_required");
  });
});
