import { describe, expect, it, vi } from "vitest";
import { createApp } from "../src/app.js";
import { CpClient } from "../src/cp/client.js";
import { terminusByStation } from "../src/services/stations.js";
import * as network from "./made-up.js";
import { TEST_CONFIG } from "./test-config.js";

const stations = JSON.stringify(network.stations());
const trains = JSON.stringify(network.trains());

function setup(trainsResponse: () => Response = () => new Response(trains)) {
  const urls: string[] = [];
  const fetchImpl = vi.fn(async (url: string) => {
    urls.push(url);
    return url.endsWith("/stations") ? new Response(stations) : trainsResponse();
  }) as unknown as typeof fetch;
  const app = createApp({ cp: new CpClient(fetchImpl, async () => TEST_CONFIG) });
  return { app, urls };
}

describe("GET /stations/catalogue", () => {
  it("returns every station with lines and terminus classes", async () => {
    const { app } = setup();
    const res = await app.request("/stations/catalogue");
    expect(res.status).toBe(200);
    const body = (await res.json()) as { count: number; generatedAt: string; stations: Record<string, any>[] };
    expect(body.count).toBe(12);
    expect(body.stations).toHaveLength(12);
    const ponteAlta = body.stations.find((s) => s.code === "90-140")!;
    expect(ponteAlta).toMatchObject({ name: "Ponte Alta", lines: ["1", "3", "6"], lineCount: 3, region: null });
    expect(typeof ponteAlta.latitude).toBe("number");
    expect(ponteAlta.terminus).toEqual({ classes: ["R", "U"], trains: { R: 1, U: 2 } });
    const order = ["AP", "IC", "IR", "INT", "R", "U", "HIST"];
    for (const s of body.stations) {
      expect(s.terminus.classes).toEqual(order.filter((c) => c in s.terminus.trains));
    }
    expect(Number.isNaN(Date.parse(body.generatedAt))).toBe(false);
  });

  it("caches: a second call makes no CP call", async () => {
    const { app, urls } = setup();
    await app.request("/stations/catalogue");
    const n = urls.length;
    expect(n).toBe(2);
    await app.request("/stations/catalogue");
    expect(urls).toHaveLength(n);
  });

  it("omits terminus classes (null) when /trains fails, and retries later", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const { app } = setup(() => new Response("{}", { status: 500 }));
    const body = (await (await app.request("/stations/catalogue")).json()) as { stations: { terminus: unknown }[] };
    expect(body.stations.every((s) => s.terminus === null)).toBe(true);
    vi.restoreAllMocks();
  });

  it("does not change find_stations output", async () => {
    const { app } = setup();
    const body = (await (await app.request("/stations?query=Ponte%20Alta")).json()) as { stations: object[] };
    expect(Object.keys(body.stations[0]!).sort()).toEqual(["code", "latitude", "lines", "longitude", "name"]);
  });
});

describe("terminusByStation", () => {
  const t = (n: number, code: string, o: string, d: string) => ({
    trainNumber: n,
    trainService: { code, designation: "x" },
    trainOrigin: { code: o, designation: o },
    trainDestination: { code: d, designation: d },
  });

  it("maps service codes to classes and counts distinct trains at both ends", () => {
    const m = terminusByStation([t(1, "2", "A", "B"), t(1, "2", "A", "B"), t(2, "55", "A", "C"), t(3, "40", "B", "C"), t(4, "99", "A", "B")]);
    expect(m.get("A")).toEqual({ IC: 1, U: 1 });
    expect(m.get("B")).toEqual({ IC: 1, R: 1 });
    expect(m.get("C")).toEqual({ U: 1, R: 1 });
  });
});
