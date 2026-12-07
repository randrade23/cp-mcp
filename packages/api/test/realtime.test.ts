import { describe, expect, it } from "vitest";
import { CpClient } from "../src/cp/client.js";
import type { CpTrainTimetable } from "../src/cp/types.js";
import { lisbonToEpoch } from "../src/lib/time.js";
import { liveRunDate, RealtimeService } from "../src/services/realtime.js";
import { runningTrain } from "./made-up.js";
import { TEST_CONFIG } from "./test-config.js";

// 15 minutes late on the evening of 2026-11-18.
const timetable = runningTrain();

/** Same train, but scheduled to reach its terminus at 00:50 the next day. */
const overnight: CpTrainTimetable = {
  ...timetable,
  trainStops: timetable.trainStops.map((s, i, all) => (i === all.length - 1 ? { ...s, arrival: "00:50" } : s)),
};

/** CP answers with the same realtime overlay whatever date is asked for. */
function serviceReturning(raw: CpTrainTimetable) {
  const fetchImpl = (async () =>
    new Response(JSON.stringify(raw), { status: 200, headers: { "content-type": "application/json" } })) as unknown as typeof fetch;
  return new RealtimeService(new CpClient(fetchImpl, async () => TEST_CONFIG));
}

const TONIGHT = lisbonToEpoch("2026-11-18", "21:00");

describe("liveRunDate", () => {
  it("is today for a train that arrives the same day", () => {
    expect(liveRunDate(timetable, TONIGHT)).toBe("2026-11-18");
    expect(liveRunDate(timetable, lisbonToEpoch("2026-11-19", "00:30"))).toBe("2026-11-19");
  });

  it("is yesterday while an overnight train may still be running", () => {
    expect(liveRunDate(overnight, lisbonToEpoch("2026-11-19", "00:30"))).toBe("2026-11-18");
    expect(liveRunDate(overnight, lisbonToEpoch("2026-11-19", "03:50"))).toBe("2026-11-18");
    expect(liveRunDate(overnight, lisbonToEpoch("2026-11-19", "03:51"))).toBe("2026-11-19");
  });
});

describe("RealtimeService.train", () => {
  const svc = serviceReturning(timetable);

  it("keeps live data for the run CP is tracking", async () => {
    const t = await svc.train(702, "2026-11-18", TONIGHT);
    expect(t.realtime).toBe(true);
    expect(t.status).toBe("IN_TRANSIT");
    expect(t.delayMinutes).toBe(15);
    expect(t.stops.some((s) => s.estimatedDeparture != null)).toBe(true);
  });

  it("does not report today's live data for a future run", async () => {
    const t = await svc.train(702, "2026-11-25", TONIGHT);
    expect(t.realtime).toBe(false);
    expect(t.status).toBe("NOT_STARTED");
    expect(t.delayMinutes).toBeNull();
    expect(t.lastStation).toBeNull();
    expect(t.position).toBeNull();
    expect(t.stops.every((s) => s.estimatedArrival == null && s.estimatedDeparture == null)).toBe(true);
    expect(t.stops.every((s) => s.delayMinutes == null && s.platform == null && !s.passed)).toBe(true);
    // The schedule itself is kept.
    expect(t.stops[0]).toMatchObject({ scheduledDeparture: "18:10" });
    expect(t.stops.map((s) => s.station.code)).toEqual(timetable.trainStops.map((s) => s.station.code));
  });

  it("does not report today's live data for a past run", async () => {
    const t = await svc.train(702, "2026-11-11", TONIGHT);
    expect(t.realtime).toBe(false);
    expect(t.status).toBe("UNKNOWN");
    expect(t.delayMinutes).toBeNull();
    expect(t.stops.some((s) => s.passed)).toBe(false);
  });

  it("keeps live data for last night's overnight train after midnight", async () => {
    const t = await serviceReturning(overnight).train(702, "2026-11-18", lisbonToEpoch("2026-11-19", "00:30"));
    expect(t.realtime).toBe(true);
    expect(t.status).toBe("IN_TRANSIT");
  });
});
