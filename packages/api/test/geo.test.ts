import { describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { CpClient } from "../src/cp/client.js";
import { haversineKm, round1 } from "../src/lib/geo.js";
import { nearestStations, type Station } from "../src/services/stations.js";
import * as network from "./made-up.js";
import { TEST_CONFIG } from "./test-config.js";

const raw = network.stations();
const stations: Station[] = raw.map((s) => ({
  code: s.code,
  name: s.designation,
  latitude: Number(s.latitude),
  longitude: Number(s.longitude),
  lines: s.railways ?? [],
}));
/** Nearest first: Águas Mansas 1 km, Vale Claro 1.7 km, then Porto Novo and the rest. */
const HERE = { latitude: 40, longitude: -8.3 };

describe("haversineKm", () => {
  it("is zero for the same point", () => {
    expect(haversineKm(41, -8, 41, -8)).toBe(0);
  });
  it("matches known distances", () => {
    // Lisboa (38.7223, -9.1393) to Porto (41.1579, -8.6291): ~274 km
    expect(haversineKm(38.7223, -9.1393, 41.1579, -8.6291)).toBeCloseTo(274, -1);
    // one degree of latitude ~111.2 km
    expect(haversineKm(0, 0, 1, 0)).toBeCloseTo(111.2, 1);
  });
  it("is symmetric", () => {
    expect(haversineKm(41.1, -8.5, 38.7, -9.1)).toBeCloseTo(haversineKm(38.7, -9.1, 41.1, -8.5), 9);
  });
  it("rounds to 0.1", () => {
    expect(round1(1.6913)).toBe(1.7);
    expect(round1(0.04)).toBe(0);
  });
});

describe("nearestStations", () => {
  const mk = (name: string, latitude: number | null, longitude: number | null): Station => ({ code: name, name, latitude, longitude, lines: [] });
  const set = [mk("Far", 41, -8), mk("Near", 40.01, -8), mk("Mid", 40.5, -8), mk("NoCoords", null, null)];

  it("sorts by distance and skips stations without coordinates", () => {
    expect(nearestStations(set, 40, -8).map((s) => s.name)).toEqual(["Near", "Mid", "Far"]);
  });
  it("applies the default limit of 5 and an explicit limit", () => {
    const many = Array.from({ length: 8 }, (_, i) => mk(`S${i}`, 40 + i / 100, -8));
    expect(nearestStations(many, 40, -8)).toHaveLength(5);
    expect(nearestStations(many, 40, -8, { limit: 2 }).map((s) => s.name)).toEqual(["S0", "S1"]);
  });
  it("filters by max distance", () => {
    expect(nearestStations(set, 40, -8, { maxDistanceKm: 60 }).map((s) => s.name)).toEqual(["Near", "Mid"]);
    expect(nearestStations(set, 40, -8, { maxDistanceKm: 0.1 })).toEqual([]);
  });
  it("rounds distance to 0.1 km and keeps code, name and coordinates", () => {
    const [first] = nearestStations(set, 40, -8);
    expect(first).toMatchObject({ code: "Near", name: "Near", latitude: 40.01, longitude: -8, distance_km: 1.1 });
  });
  it("breaks ties by name", () => {
    expect(nearestStations([mk("B", 41, -8), mk("A", 41, -8)], 40, -8).map((s) => s.name)).toEqual(["A", "B"]);
  });

  it("ranks CP's stations, whose coordinates are strings", () => {
    const top = nearestStations(stations, HERE.latitude, HERE.longitude, { limit: 3 });
    expect(top.map((s) => [s.name, s.distance_km])).toEqual([
      ["Águas Mansas - Moinho", 1],
      ["Vale Claro", 1.7],
      ["Porto Novo", 11.1],
    ]);
  });
});

describe("GET /stations/near", () => {
  const fetchImpl = (async () =>
    new Response(JSON.stringify(raw), { status: 200, headers: { "content-type": "application/json" } })) as unknown as typeof fetch;
  const app = () => createApp({ cp: new CpClient(fetchImpl, async () => TEST_CONFIG) });

  it("returns the nearest stations", async () => {
    const res = await app().request("/stations/near?latitude=40&longitude=-8.3&limit=3");
    expect(res.status).toBe(200);
    const body = (await res.json()) as { stations: { name: string; distance_km: number; latitude: number }[] };
    expect(body.stations).toHaveLength(3);
    expect(body.stations.map((s) => s.name)).toContain("Vale Claro");
    expect(body.stations[0]?.distance_km).toBe(1);
  });
  it("returns coordinates trimmed to 6 decimals and find_stations carries them too", async () => {
    const near = (await (await app().request("/stations/near?latitude=40&longitude=-8.3")).json()) as { stations: { code: string; latitude: number; longitude: number }[] };
    expect(near.stations.find((s) => s.code === "90-110")).toMatchObject({ latitude: 40.014999, longitude: -8.3 });
    const found = (await (await app().request("/stations?query=vale%20claro")).json()) as { stations: unknown[] };
    expect(found.stations).toEqual([{ code: "90-110", name: "Vale Claro", latitude: 40.014999, longitude: -8.3, lines: ["1"] }]);
  });
  it("honours max_distance_km", async () => {
    const res = await app().request("/stations/near?latitude=40&longitude=-8.3&max_distance_km=1.5");
    expect(((await res.json()) as { stations: unknown[] }).stations).toHaveLength(1);
  });
  it("validates input", async () => {
    for (const q of ["latitude=91&longitude=0", "latitude=41", "latitude=41&longitude=-8&limit=21", "latitude=41&longitude=-8&max_distance_km=0"]) {
      expect((await app().request(`/stations/near?${q}`)).status).toBe(400);
    }
  });
});
