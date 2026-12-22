import { describe, expect, it, vi } from "vitest";
import { CpClient } from "../src/cp/client.js";
import type { CpTrain } from "../src/cp/types.js";
import { reservationRequired } from "../src/lib/service.js";
import { JourneyService, normalizeJourney } from "../src/services/journeys.js";
import { normalizeBoard, normalizeTrain } from "../src/services/realtime.js";
import { routesByTrain, StationDirectory, type Station } from "../src/services/stations.js";
import { board, runningTrain, trains as catalogueRows, whileRunning } from "./made-up.js";
import { TEST_CONFIG } from "./test-config.js";

const stationOf = (code: string, name: string): Station => ({ code, name, latitude: null, longitude: null, lines: [] });

describe("reservationRequired", () => {
  it("is true for Alfa Pendular and Intercidades only", () => {
    expect(reservationRequired("AP")).toBe(true);
    expect(reservationRequired("ic")).toBe(true);
    for (const code of ["R", "IR", "U", "UR", "INT", "HIST", "", null, undefined]) expect(reservationRequired(code)).toBe(false);
  });

  it("is set on board rows, train status and journey legs", () => {
    const view = normalizeBoard(board(), stationOf("90-180", "Campo Verde"), "2026-12-17", "departures");
    const byService = new Map(view.entries.map((e) => [e.service.code, e.reservationRequired]));
    expect(byService.get("AP")).toBe(true);
    expect(byService.get("IC")).toBe(true);
    for (const [code, flag] of byService) if (code !== "AP" && code !== "IC") expect(flag).toBe(false);

    const train = runningTrain();
    expect(normalizeTrain(train, "2026-12-17", false).reservationRequired).toBe(train.serviceCode.code === "IC");

    const search = whileRunning.changing();
    for (const leg of normalizeJourney(search.outwardTrip![0]!).legs) {
      expect(leg.reservationRequired).toBe(["AP", "IC"].includes(leg.service.code));
    }
  });
});

const row = (n: number, svc: string, o: [string, string], d: [string, string]): CpTrain => ({
  trainNumber: n,
  trainService: { code: svc, designation: svc },
  trainOrigin: { code: o[0], designation: o[1] },
  trainDestination: { code: d[0], designation: d[1] },
});

describe("routesByTrain", () => {
  it("maps each train to its origin and final destination, collapsing repeated rows", () => {
    const rows = [
      row(120, "1", ["94-2006", "Porto Campanhã"], ["94-30007", "Lisboa Santa Apolónia"]),
      row(120, "1", ["94-2006", "Porto Campanhã"], ["94-30007", "Lisboa Santa Apolónia"]),
    ];
    expect(routesByTrain(rows).get(120)).toEqual({
      origin: { code: "94-2006", name: "Porto Campanhã" },
      destination: { code: "94-30007", name: "Lisboa Santa Apolónia" },
    });
  });

  it("leaves out a train whose rows disagree, and rows without a destination", () => {
    const rows = [
      row(15501, "4", ["a", "Porto São Bento"], ["b", "Caíde"]),
      row(15501, "4", ["a", "Porto São Bento"], ["c", "Marco de Canaveses"]),
      { ...row(7, "4", ["a", "A"], ["b", "B"]), trainDestination: undefined as never },
    ];
    expect(routesByTrain(rows).size).toBe(0);
  });
});

describe("journey legs carry the train's route", () => {
  const search = whileRunning.changing();
  const j = search.outwardTrip![0]!;
  const through = j.travelSections[1]!;

  it("gives a through train its final destination, not where the leg ends", () => {
    const routes = new Map([[through.trainNumber, { origin: { code: "o", name: "Porto São Bento" }, destination: { code: "d", name: "Faro" } }]]);
    const legs = normalizeJourney(j, routes).legs;
    expect(legs[1]).toMatchObject({ to: { name: "Praia Larga" }, destination: { name: "Faro" }, origin: { name: "Porto São Bento" } });
    expect(legs[0]).toMatchObject({ origin: null, destination: null });
  });

  it("leaves the route null without a lookup", () => {
    expect(normalizeJourney(j).legs.every((l) => l.origin === null && l.destination === null)).toBe(true);
  });

  it("JourneyService reads the routes once the search has results, and survives their absence", async () => {
    const cp = { travel: vi.fn(async () => ({ ...search, outwardTrip: [j] })) } as unknown as CpClient;
    const routes = vi.fn(async () => new Map([[through.trainNumber, { origin: { code: "o", name: "X" }, destination: { code: "d", name: "Faro" } }]]));
    const params = { from: stationOf("1", "Rio Tinto"), to: stationOf("2", "Aveiro"), date: "2026-12-17", passengers: 1, after: "00:00" };
    const res = await new JourneyService(cp, routes).search(params);
    expect(res.outward[0]!.legs[1]!.destination?.name).toBe("Faro");
    const bare = await new JourneyService(cp).search(params);
    expect(bare.outward[0]!.legs[1]!.destination).toBeNull();
  });
});

describe("StationDirectory.routes", () => {
  const trains = catalogueRows();
  const setup = (respond: () => Response) => {
    const fetchImpl = vi.fn(async () => respond()) as unknown as typeof fetch;
    return { dir: new StationDirectory(new CpClient(fetchImpl, async () => TEST_CONFIG)), fetchImpl };
  };

  it("costs one CP call, then comes from the cache", async () => {
    const { dir, fetchImpl } = setup(() => new Response(JSON.stringify(trains)));
    const first = await dir.routes();
    expect(first.get(901)?.destination.name).toBe("Cidade Nova");
    await dir.routes();
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("returns an empty map, not an error, when the catalogue is unavailable", async () => {
    const { dir } = setup(() => new Response("boom", { status: 500 }));
    vi.spyOn(console, "warn").mockImplementation(() => {});
    expect((await dir.routes()).size).toBe(0);
  });
});
