import { describe, expect, it } from "vitest";
import { CpClient } from "../src/cp/client.js";
import type { CpTrainTimetable } from "../src/cp/types.js";
import { lisbonToEpoch } from "../src/lib/time.js";
import { BOARD_TTL_MS, liveRunDate, RealtimeService } from "../src/services/realtime.js";
import { board, runningTrain } from "./made-up.js";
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

describe("RealtimeService.board", () => {
  const CAMPO_VERDE = { code: "90-180", name: "Campo Verde" } as Parameters<RealtimeService["board"]>[0];

  function setup() {
    const starts: (string | null)[] = [];
    let now = lisbonToEpoch("2026-11-18", "20:40");
    let status = 200;
    const fetchImpl = (async (url: string) => {
      starts.push(new URL(url).searchParams.get("start"));
      return new Response(JSON.stringify(board()), { status });
    }) as unknown as typeof fetch;
    const svc = new RealtimeService(new CpClient(fetchImpl, async () => TEST_CONFIG), () => now);
    const read = (after?: string, date = "2026-11-18", direction: "departures" | "arrivals" = "departures") => svc.board(CAMPO_VERDE, date, direction, { after });
    return { starts, read, wait: (ms: number) => void (now += ms), answer: (s: number) => void (status = s) };
  }

  it("asks CP once for questions about the same half hour, and still cuts each at its own time", async () => {
    const { starts, read } = setup();
    const [now, at, later] = await Promise.all([read(), read("20:31"), read("20:59")]);
    expect(starts).toEqual(["20:30"]);
    const trains = (b: typeof now) => b.entries.map((e) => e.trainNumber);
    // 5010 leaves at 20:56, expected 21:01; 901 was due at 20:35 but runs 40 min late: both still to come at 20:59.
    expect(trains(at)).toEqual(expect.arrayContaining([901, 704, 5010]));
    expect(trains(later)).toEqual(expect.arrayContaining([901, 704, 5010]));
    expect(trains(await read("21:05"))).not.toContain(5010);
    expect(starts).toEqual(["20:30", "21:00"]);
  });

  it("reads again after 30 seconds, and for another day or direction", async () => {
    const { starts, read, wait } = setup();
    await read("20:40");
    wait(BOARD_TTL_MS - 1);
    await read("20:40");
    expect(starts).toHaveLength(1);
    wait(1);
    await read("20:40");
    await read("20:40", "2026-11-19");
    await read("20:40", "2026-11-18", "arrivals");
    expect(starts).toHaveLength(4);
  });

  it("does not keep a failure", async () => {
    const { starts, read, answer } = setup();
    answer(500);
    await expect(read("20:40")).rejects.toMatchObject({ name: "CpApiError" });
    answer(200);
    expect((await read("20:40")).entries.length).toBeGreaterThan(0);
    expect(starts).toHaveLength(2);
  });
});
