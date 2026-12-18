import { describe, expect, it } from "vitest";
import type { CpJourney, CpJourneySearchResponse } from "../src/cp/types.js";
import { addMinutes } from "../src/lib/time.js";
import { type JourneyView, normalizeJourney } from "../src/services/journeys.js";
import { afterRunning, whileRunning } from "./made-up.js";

/** The journey leaving at `departure`, normalized, plus CP's raw one. */
function journey(search: CpJourneySearchResponse, departure: string): { raw: CpJourney; view: JourneyView } {
  const raw = search.outwardTrip!.find((j) => j.departureTime === departure);
  if (!raw) throw new Error(`no journey at ${departure}`);
  return { raw, view: normalizeJourney(raw) };
}

const live = (v: JourneyView) =>
  v.legs.map((l) => ({
    train: l.trainNumber,
    estimatedDeparture: l.estimatedDeparture,
    estimatedArrival: l.estimatedArrival,
    delayMinutes: l.delayMinutes,
    cancelled: l.cancelled,
  }));

describe("addMinutes", () => {
  it("adds minutes and wraps around midnight", () => {
    expect(addMinutes("18:55", 1)).toBe("18:56");
    expect(addMinutes("23:50", 15)).toBe("00:05");
    expect(addMinutes("00:10", -15)).toBe("23:55");
  });
});

// While the trains run, CP fills the live section's ETD/ETA with the whole journey's times, and sends no live data
// on the other leg.
describe("multi-leg journeys while running (section ETD/ETA are the journey's)", () => {
  it("does not give the first leg the journey's arrival", () => {
    // 5021 to Ponte Alta 10:15, 1 min late, then 5001 to Praia Larga 11:30. CP: section ETA "11:31" = 11:30 + 1.
    const { raw, view } = journey(whileRunning.changing(), "10:05");
    expect(raw.travelSections[0]!.ETA).toBe("11:31");
    expect(live(view)).toEqual([
      { train: 5021, estimatedDeparture: "10:06", estimatedArrival: "10:16", delayMinutes: 1, cancelled: false },
      { train: 5001, estimatedDeparture: null, estimatedArrival: null, delayMinutes: null, cancelled: false },
    ]);
  });

  it("gives a first leg on time its own arrival, not the journey's 12:00", () => {
    const { raw, view } = journey(whileRunning.changing(), "10:35");
    expect(raw.travelSections[0]!.ETA).toBe("12:00");
    expect(view.legs[0]).toMatchObject({ trainNumber: 5023, arrival: "10:45", estimatedDeparture: "10:35", estimatedArrival: "10:45" });
    expect(view.legs[1]).toMatchObject({ trainNumber: 5003, estimatedDeparture: null, estimatedArrival: null });
  });

  it("does not give the last leg the journey's departure", () => {
    // 5041 at 13:10, then 5007 at 13:25. CP: 5007 ETD "13:10".
    const { raw, view } = journey(whileRunning.secondLegLive(), "13:10");
    expect(raw.travelSections[1]!.ETD).toBe("13:10");
    expect(live(view)).toEqual([
      { train: 5041, estimatedDeparture: null, estimatedArrival: null, delayMinutes: null, cancelled: false },
      { train: 5007, estimatedDeparture: "13:25", estimatedArrival: "14:35", delayMinutes: 0, cancelled: false },
    ]);
  });

  it("treats delay -1 as cancelled, with no delay and no estimates", () => {
    // 5025 CANCELLED; IC 706 AT_ORIGIN but delay -1 (as when all its stops are suppressed), with the journey's times.
    const { raw, view } = journey(whileRunning.changing(), "11:05");
    expect(raw.travelSections.map((x) => [x.status, x.delay, x.ETD])).toEqual([
      ["CANCELLED", -1, null],
      ["AT_ORIGIN", -1, "11:05"],
    ]);
    expect(live(view)).toEqual([
      { train: 5025, estimatedDeparture: null, estimatedArrival: null, delayMinutes: null, cancelled: true },
      { train: 706, estimatedDeparture: null, estimatedArrival: null, delayMinutes: null, cancelled: true },
    ]);
    expect(view.cancelled).toBe(true);
  });

  it("marks a single-leg journey with delay -1 cancelled", () => {
    const { view } = journey(whileRunning.direct(), "11:40");
    expect(view.cancelled).toBe(true);
    expect(view.legs[0]).toMatchObject({ trainNumber: 706, cancelled: true, delayMinutes: null, estimatedDeparture: null, estimatedArrival: null });
    const ok = journey(whileRunning.direct(), "10:20").view;
    expect(ok.cancelled).toBe(false);
    expect(ok.legs[0]).toMatchObject({ trainNumber: 5001, cancelled: false, delayMinutes: null, estimatedDeparture: null });
  });
});

describe("legs with live trainStops", () => {
  const s = afterRunning();

  it("keeps a single-leg journey's live times as CP gives them", () => {
    const { raw, view } = journey(s, "08:00");
    const sec = raw.travelSections[0]!;
    expect([sec.ETD, sec.ETA, sec.delay]).toEqual(["08:00", "09:19", 9]);
    expect(live(view)).toEqual([{ train: 5061, estimatedDeparture: "08:00", estimatedArrival: "09:19", delayMinutes: 9, cancelled: false }]);
    expect(view).toMatchObject({ cancelled: false, delayMinutes: 9 });
  });

  it("takes each leg of a two-leg journey from its own stops", () => {
    expect(live(journey(s, "09:00").view)).toEqual([
      { train: 5063, estimatedDeparture: "09:01", estimatedArrival: "09:05", delayMinutes: 1, cancelled: false },
      { train: 5065, estimatedDeparture: "09:17", estimatedArrival: "10:28", delayMinutes: 3, cancelled: false },
    ]);
  });

  it("prefers the stops over journey-wide section times", () => {
    // The pattern seen while running, applied to this journey: leg 1 carries the journey's arrival, leg 2 its departure.
    const { raw } = journey(s, "09:00");
    const sections = raw.travelSections.map((x) => ({ ...x }));
    sections[0]!.ETA = raw.arrivalTime;
    sections[1]!.ETD = raw.departureTime;
    const view = normalizeJourney({ ...raw, travelSections: sections });
    expect(view.legs.map((l) => [l.estimatedDeparture, l.estimatedArrival])).toEqual([
      ["09:01", "09:05"],
      ["09:17", "10:28"],
    ]);
  });

  it("uses the stops when CP leaves the section empty", () => {
    const { raw, view } = journey(s, "14:00");
    expect(raw.travelSections.map((x) => [x.ETD ?? null, x.ETA ?? null])).toEqual([
      [null, null],
      ["14:25", "14:54"],
      [null, null],
    ]);
    expect(live(view)).toEqual([
      { train: 5071, estimatedDeparture: "14:05", estimatedArrival: "14:19", delayMinutes: null, cancelled: false },
      { train: 5073, estimatedDeparture: "14:25", estimatedArrival: "14:54", delayMinutes: 4, cancelled: false },
      { train: -1, estimatedDeparture: null, estimatedArrival: null, delayMinutes: null, cancelled: false },
    ]);
  });

  it("handles a three-leg journey", () => {
    expect(live(journey(s, "15:00").view)).toEqual([
      { train: 5075, estimatedDeparture: "15:03", estimatedArrival: "15:14", delayMinutes: 0, cancelled: false },
      { train: 5077, estimatedDeparture: "15:29", estimatedArrival: "15:58", delayMinutes: 8, cancelled: false },
      { train: -1, estimatedDeparture: null, estimatedArrival: null, delayMinutes: null, cancelled: false },
    ]);
  });

  it("moves the timetable time by the stop's own delay when there is no estimate", () => {
    const { view } = journey(s, "17:00");
    expect(view.legs[0]).toMatchObject({ trainNumber: 5081, estimatedDeparture: "17:00", estimatedArrival: "17:47", delayMinutes: 12 });
  });

  it("marks a cancelled leg and the journey", () => {
    const { view } = journey(s, "22:00");
    expect(live(view)).toEqual([
      { train: 5085, estimatedDeparture: "22:00", estimatedArrival: "22:42", delayMinutes: 1, cancelled: false },
      { train: 5087, estimatedDeparture: null, estimatedArrival: null, delayMinutes: null, cancelled: true },
    ]);
    expect(view).toMatchObject({ cancelled: true, partiallyCancelled: false });
    expect(journey(s, "23:15").view.legs[0]).toMatchObject({ trainNumber: 5089, cancelled: true, delayMinutes: null });
  });
});
