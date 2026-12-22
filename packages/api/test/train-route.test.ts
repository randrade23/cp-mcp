import { describe, expect, it, vi } from "vitest";
import { CpClient } from "../src/cp/client.js";
import type { CpTrain } from "../src/cp/types.js";
import { reservationRequired } from "../src/lib/service.js";
import { JourneyService, normalizeJourney } from "../src/services/journeys.js";
import { AppError } from "../src/lib/errors.js";
import { CpGuard } from "../src/lib/cp-guard.js";
import { normalizeBoard, normalizeTrain, RealtimeService } from "../src/services/realtime.js";
import { routesByTrain, StationDirectory, type Station } from "../src/services/stations.js";
import { TrainRouteResolver } from "../src/services/train-routes.js";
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
    expect(routesByTrain(rows).routes.get(120)).toEqual({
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
    const { routes, ambiguous } = routesByTrain(rows);
    expect(routes.size).toBe(0);
    expect([...ambiguous]).toEqual([15501]);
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
    expect(first.routes.get(901)?.destination.name).toBe("Cidade Nova");
    await dir.routes();
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("returns an empty map, not an error, when the catalogue is unavailable", async () => {
    const { dir } = setup(() => new Response("boom", { status: 500 }));
    vi.spyOn(console, "warn").mockImplementation(() => {});
    expect((await dir.routes()).routes.size).toBe(0);
  });
});

describe("TrainRouteResolver: ambiguous trains resolved by status", () => {
  const ST = { porto: "94-2006", rioTinto: "94-3038", caide: "94-4000", marco: "94-5000" };
  const catalogue = [
    row(120, "1", [ST.porto, "Porto Campanhã"], ["94-30007", "Lisboa Santa Apolónia"]),
    row(15501, "4", [ST.porto, "Porto São Bento"], [ST.caide, "Caíde"]),
    row(15501, "4", [ST.porto, "Porto São Bento"], [ST.marco, "Marco de Canaveses"]),
  ];
  const stopOf = (code: string, name: string, i: number) => ({
    station: { code, designation: name },
    arrival: i === 0 ? null : "10:00",
    departure: "10:00",
    ETA: null,
    ETD: null,
    delay: null,
    platform: null,
    supression: null,
  });
  /** A status for 15501: Porto São Bento, Rio Tinto, then `last`. */
  const timetable = (last: [string, string]) => ({
    trainNumber: 15501,
    serviceCode: { code: "R", designation: "Regional" },
    status: "NOT_STARTED",
    delay: null,
    trainStops: [stopOf(ST.porto, "Porto São Bento", 0), stopOf(ST.rioTinto, "Rio Tinto", 1), stopOf(last[0], last[1], 2)],
  });

  function setup(statusFor: (url: string) => Response | Promise<Response>, opts: { timeoutMs?: number; now?: () => number } = {}) {
    const urls: string[] = [];
    const fetchImpl = vi.fn(async (input: Parameters<typeof fetch>[0]) => {
      const url = String(input);
      urls.push(url);
      return url.endsWith("/trains") ? new Response(JSON.stringify(catalogue)) : statusFor(url);
    }) as unknown as typeof fetch;
    const cp = new CpClient(fetchImpl, async () => TEST_CONFIG);
    const resolver = new TrainRouteResolver(new StationDirectory(cp), new RealtimeService(cp), opts);
    const statusCalls = () => urls.filter((u) => u.includes("/timetable/")).length;
    return { resolver, statusCalls, urls };
  }
  const leg = { trainNumber: 15501, from: ST.porto, to: ST.rioTinto };
  const ok = (last: [string, string]) => () => new Response(JSON.stringify(timetable(last)));

  it("resolves an ambiguous number by status, from the train's own ends and not the leg's alighting station", async () => {
    const { resolver, urls } = setup(ok([ST.marco, "Marco de Canaveses"]));
    const routes = await resolver.routes([leg], "2026-12-23");
    expect(routes.get(15501)).toEqual({
      origin: { code: ST.porto, name: "Porto São Bento" },
      destination: { code: ST.marco, name: "Marco de Canaveses" },
    });
    expect(routes.get(15501)?.destination.name).not.toBe("Rio Tinto");
    expect(urls.some((u) => u.endsWith("/trains/15501/timetable/2026-12-23"))).toBe(true);
  });

  it("makes no status call for an unambiguous number", async () => {
    const { resolver, statusCalls } = setup(ok([ST.marco, "Marco de Canaveses"]));
    const routes = await resolver.routes([{ trainNumber: 120, from: ST.porto, to: "94-30007" }], "2026-12-23");
    expect(routes.get(120)?.destination.name).toBe("Lisboa Santa Apolónia");
    expect(statusCalls()).toBe(0);
  });

  it("looks a (number, date) up once, then answers from the cache; another date is its own lookup", async () => {
    const { resolver, statusCalls } = setup((url) =>
      new Response(JSON.stringify(timetable(url.includes("2026-12-23") ? [ST.marco, "Marco de Canaveses"] : [ST.caide, "Caíde"]))),
    );
    expect((await resolver.routes([leg], "2026-12-23")).get(15501)?.destination.name).toBe("Marco de Canaveses");
    expect((await resolver.routes([leg], "2026-12-23")).get(15501)?.destination.name).toBe("Marco de Canaveses");
    expect(statusCalls()).toBe(1);
    expect((await resolver.routes([leg], "2026-12-24")).get(15501)?.destination.name).toBe("Caíde");
    expect(statusCalls()).toBe(2);
  });

  it("expires a good answer at the end of the Lisbon day", async () => {
    let now = Date.parse("2026-12-23T22:00:00Z");
    const { resolver, statusCalls } = setup(ok([ST.marco, "Marco de Canaveses"]), { now: () => now });
    await resolver.routes([leg], "2026-12-23");
    now += 30 * 60 * 1000;
    await resolver.routes([leg], "2026-12-23");
    expect(statusCalls()).toBe(1);
    now = Date.parse("2026-12-24T00:01:00Z");
    await resolver.routes([leg], "2026-12-23");
    expect(statusCalls()).toBe(2);
  });

  it("leaves the route out on a status error, and retries only after the short failure TTL", async () => {
    let now = Date.parse("2026-12-23T10:00:00Z");
    let fail = true;
    const { resolver, statusCalls } = setup(() => (fail ? new Response("boom", { status: 500 }) : ok([ST.marco, "Marco de Canaveses"])()), {
      now: () => now,
    });
    vi.spyOn(console, "warn").mockImplementation(() => {});
    expect((await resolver.routes([leg], "2026-12-23")).has(15501)).toBe(false);
    await resolver.routes([leg], "2026-12-23");
    expect(statusCalls()).toBe(1);
    fail = false;
    now += 6 * 60 * 1000;
    expect((await resolver.routes([leg], "2026-12-23")).get(15501)?.destination.name).toBe("Marco de Canaveses");
    expect(statusCalls()).toBe(2);
  });

  it("leaves the route out when the train does not run that day", async () => {
    const { resolver } = setup(() => new Response(JSON.stringify({ code: "x" }), { status: 404 }));
    expect((await resolver.routes([leg], "2026-12-23")).has(15501)).toBe(false);
  });

  it("does not wait longer than the timeout for a slow status", async () => {
    const { resolver } = setup(() => new Promise<Response>(() => {}), { timeoutMs: 30 });
    const started = Date.now();
    expect((await resolver.routes([leg], "2026-12-23")).has(15501)).toBe(false);
    expect(Date.now() - started).toBeLessThan(1000);
  });

  it("leaves the route out when the status does not call at the leg's stations", async () => {
    const { resolver } = setup(ok([ST.marco, "Marco de Canaveses"]));
    expect((await resolver.routes([{ ...leg, from: "94-9999" }], "2026-12-23")).has(15501)).toBe(false);
  });

  it("leaves the route out on CP_UNAVAILABLE (guard cool-down) without calling CP", async () => {
    const guard = new CpGuard({ maxRps: 4, burst: 20, cooldownSeconds: 600, maxQueueWaitMs: 1000, log: () => {} });
    vi.spyOn(guard, "acquire").mockRejectedValue(new AppError(503, "CP_UNAVAILABLE", "cool-down"));
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify(catalogue))) as unknown as typeof fetch;
    const cp = new CpClient(fetchImpl, async () => TEST_CONFIG, guard);
    const resolver = new TrainRouteResolver(
      { routes: async () => routesByTrain(catalogue) } as unknown as StationDirectory,
      new RealtimeService(cp),
    );
    expect((await resolver.routes([leg], "2026-12-23")).has(15501)).toBe(false);
  });

  it("JourneyService: an ambiguous leg gets its route by date, and a throwing resolver does not fail the search", async () => {
    const search = whileRunning.changing();
    const j = search.outwardTrip![0]!;
    const cp = { travel: vi.fn(async () => ({ ...search, outwardTrip: [j], returnTrip: [] })) } as unknown as CpClient;
    const params = { from: stationOf("1", "Rio Tinto"), to: stationOf("2", "Aveiro"), date: "2026-12-23", passengers: 1, after: "00:00" };
    const n = j.travelSections[0]!.trainNumber;
    const seen: string[] = [];
    const ok1 = await new JourneyService(cp, async (legs, date) => {
      seen.push(date);
      expect(legs.map((l) => l.trainNumber)).toContain(n);
      return new Map([[n, { origin: { code: "o", name: "Porto São Bento" }, destination: { code: "d", name: "Marco" } }]]);
    }).search(params);
    expect(ok1.outward[0]!.legs[0]!.destination?.name).toBe("Marco");
    expect(seen).toEqual(["2026-12-23"]);
    const bad = await new JourneyService(cp, async () => {
      throw new Error("boom");
    }).search(params);
    expect(bad.outward[0]!.legs[0]!.destination).toBeNull();
  });
});
