import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { describe, expect, it } from "vitest";
import { compactJourneys, withNight } from "../src/compact.js";
import { createServer } from "../src/server.js";
import { fakeApi } from "./helpers.js";

const leg = (departure: string) => ({
  trainNumber: 720,
  service: { code: "IC", name: "Intercidades" },
  reservationRequired: true,
  origin: { code: "1", name: "Start" },
  destination: null,
  from: { code: "2", name: "A" },
  to: { code: "3", name: "B" },
  departure,
  arrival: "23:59",
  estimatedDeparture: null,
  delayMinutes: 0,
  cancelled: false,
  greenPass: "reservation_required",
});
const journey = (departure: string) => ({
  departure,
  arrival: "23:59",
  durationMinutes: 10,
  transfers: 0,
  services: ["IC"],
  saleableOnline: true,
  delayMinutes: null,
  cancelled: false,
  partiallyCancelled: true,
  bikesAllowed: null,
  wheelchairAccessible: true,
  prices: [{ travelClass: 1, perPassenger: 9 }],
  greenPass: "reservation_required",
  legs: [leg(departure)],
});
const search = (...departures: string[]) => ({
  from: { code: "2", name: "A" },
  to: { code: "3", name: "B" },
  date: "2026-12-18",
  returnDate: null,
  passengers: 1,
  outward: departures.map(journey),
  return: [],
  notices: [],
});
const hours = (n: number) => Array.from({ length: n }, (_, i) => `${String(6 + i).padStart(2, "0")}:00`);
type Out = { outward: { departure: string }[]; return?: unknown[]; hasMore?: boolean; nextAfter?: string; lastDeparture?: string };
const out = (v: unknown, opts?: Parameters<typeof compactJourneys>[1]) => compactJourneys(v, opts) as Out;

describe("compactJourneys", () => {
  it("drops prices, nulls and false flags", () => {
    expect(out(search("07:00"))).toEqual({
      from: { code: "2", name: "A" },
      to: { code: "3", name: "B" },
      date: "2026-12-18",
      outward: [
        {
          departure: "07:00",
          arrival: "23:59",
          durationMinutes: 10,
          transfers: 0,
          partiallyCancelled: true,
          greenPass: "reservation_required",
          legs: [
            {
              trainNumber: 720,
              service: { code: "IC", name: "Intercidades" },
              reservationRequired: true,
              from: { code: "2", name: "A" },
              to: { code: "3", name: "B" },
              departure: "07:00",
              arrival: "23:59",
              delayMinutes: 0,
            },
          ],
        },
      ],
    });
  });

  it("lists 8 and says where the list goes on and when the last one leaves", () => {
    const r = out(search(...hours(12)));
    expect(r.outward.map((j) => j.departure)).toEqual(hours(8));
    expect(r).toMatchObject({ hasMore: true, nextAfter: "14:00", lastDeparture: "17:00" });
  });

  it("says nothing of more when everything fits", () => {
    const r = out(search(...hours(8)));
    expect(r.hasMore).toBeUndefined();
    expect(r.nextAfter).toBeUndefined();
  });

  it("latest keeps the end of the day, in order", () => {
    const r = out(search(...hours(12)), { limit: 2, latest: true });
    expect(r.outward.map((j) => j.departure)).toEqual(["16:00", "17:00"]);
    expect(r).toMatchObject({ hasMore: true });
    expect(r.nextAfter).toBeUndefined();
  });

  it("never splits journeys leaving at the same time", () => {
    const r = out(search("07:00", "08:00", "08:00", "09:00"), { limit: 2 });
    expect(r.outward.map((j) => j.departure)).toEqual(["07:00", "08:00", "08:00"]);
    expect(r.nextAfter).toBe("09:00");
  });

  it("gives no nextAfter for a connection past midnight", () => {
    const r = out(search("23:00", "23:30", "00:10"), { limit: 2 });
    expect(r).toMatchObject({ hasMore: true, lastDeparture: "00:10" });
    expect(r.nextAfter).toBeUndefined();
  });

  it("cuts the return journeys too", () => {
    const r = out({ ...search("07:00"), returnDate: "2026-12-19", return: hours(10).map(journey) });
    expect(r.return).toHaveLength(8);
    expect(r.hasMore).toBe(true);
  });
});

async function call(readOnly: boolean, args: Record<string, unknown>) {
  const api = fakeApi();
  api.get.mockResolvedValue(search(...hours(12)));
  const server = createServer(api, { readOnly });
  const client = new Client({ name: "test", version: "0.0.0" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  const res = await client.callTool({ name: "search_trains", arguments: { from: "A", to: "B", ...args } });
  const tool = (await client.listTools()).tools.find((t) => t.name === "search_trains");
  return { body: JSON.parse((res.content as { text: string }[])[0]!.text), tool };
}

describe("search_trains", () => {
  it("is compact and takes limit and latest in read-only mode", async () => {
    const { body, tool } = await call(true, { limit: 200 });
    expect(body.outward).toHaveLength(12);
    expect(body.outward[0].prices).toBeUndefined();
    expect(Object.keys(tool?.inputSchema.properties ?? {})).toEqual(expect.arrayContaining(["limit", "latest"]));
    expect(tool?.inputSchema.properties).not.toHaveProperty("passengers");
    expect(tool?.description).not.toMatch(/price/i);
  });

  it("answers in full outside read-only mode", async () => {
    const { body, tool } = await call(false, {});
    expect(body.outward).toHaveLength(12);
    expect(body.outward[0].prices).toHaveLength(1);
    expect(tool?.inputSchema.properties).toHaveProperty("passengers");
  });
});

/** Porto Campanhã to Aveiro as CP filed it: 15763 at 23:50 on the 26th, 15700 at 01:00 under the 27th. */
const train = (departure: string, arrival: string, trainNumber: number) => ({
  ...journey(departure),
  arrival,
  legs: [{ ...leg(departure), arrival, trainNumber }],
});
const dated = (date: string, ...outward: ReturnType<typeof train>[]) => ({ ...search(), date, outward });
const tonight = dated("2026-12-26", train("23:50", "01:08", 15763));
const tomorrow = dated("2026-12-27", train("01:00", "02:13", 15700), train("05:31", "06:13", 180));
type Night = {
  outward: { departure: string; nextDay?: boolean }[];
  lastDeparture?: string;
  nextDayUnchecked?: boolean;
  hasMore?: boolean;
};
const rows = (r: Night) => r.outward.map((j) => [j.departure, j.nextDay ?? false]);

describe("the last trains of a night", () => {
  it("adds the next date's departures before 04:00, marked, and says the night's last", () => {
    const r = compactJourneys(withNight(tonight, tomorrow), { latest: true }) as Night;
    expect(rows(r)).toEqual([
      ["23:50", false],
      ["01:00", true],
    ]);
    expect(r.lastDeparture).toBe("01:00");
    expect(r.hasMore).toBeUndefined();
  });

  it("counts them towards the limit, from the end", () => {
    const r = compactJourneys(withNight(tonight, tomorrow), { latest: true, limit: 1 }) as Night;
    expect(rows(r)).toEqual([["01:00", true]]);
    expect(r).toMatchObject({ lastDeparture: "01:00", hasMore: true });
  });

  it("leaves the date's list alone when nothing runs after midnight", () => {
    const r = compactJourneys(withNight(tonight, dated("2026-12-27", train("05:31", "06:13", 180))), { latest: true }) as Night;
    expect(rows(r)).toEqual([["23:50", false]]);
    expect(r.lastDeparture).toBe("23:50");
  });

  it("marks a date's own rows past midnight, listing each once", () => {
    const day = dated("2026-12-26", train("23:50", "01:08", 15763), train("00:10", "00:40", 9));
    const r = compactJourneys(withNight(day, dated("2026-12-27", train("00:10", "00:40", 9))), { latest: true }) as Night;
    expect(rows(r)).toEqual([
      ["23:50", false],
      ["00:10", true],
    ]);
  });

  it("says so when the next date could not be searched", () => {
    const r = compactJourneys(withNight(tonight, undefined), { latest: true }) as Night;
    expect(rows(r)).toEqual([["23:50", false]]);
    expect(r.nextDayUnchecked).toBe(true);
  });
});

describe("search_trains latest, at 23:19 for Campanhã to Aveiro", () => {
  const ask = async (args: Record<string, unknown>, second: () => unknown = () => tomorrow) => {
    const api = fakeApi();
    api.get.mockImplementationOnce(async () => tonight).mockImplementationOnce(async () => second());
    const server = createServer(api, { readOnly: true });
    const client = new Client({ name: "test", version: "0.0.0" });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(a), client.connect(b)]);
    const res = await client.callTool({
      name: "search_trains",
      arguments: { from: "94-2006", to: "94-38000", date: "2026-12-26", after: "23:19", ...args },
    });
    expect(res.isError).toBeFalsy();
    return { api, body: JSON.parse((res.content as { text: string }[])[0]!.text) as Night };
  };

  it("searches the next date from midnight and answers with 01:00 as the last", async () => {
    const { api, body } = await ask({ latest: true });
    expect(api.get).toHaveBeenNthCalledWith(
      2,
      "/journeys",
      expect.objectContaining({ from: "94-2006", to: "94-38000", date: "2026-12-27", after: "00:00" }),
    );
    expect(rows(body)).toEqual([
      ["23:50", false],
      ["01:00", true],
    ]);
    expect(body.lastDeparture).toBe("01:00");
  });

  it("answers for the date when the second search fails", async () => {
    const { body } = await ask({ latest: true }, () => {
      throw new Error("upstream");
    });
    expect(body).toMatchObject({ lastDeparture: "23:50", nextDayUnchecked: true });
  });

  it("searches only the date asked without latest", async () => {
    const { api, body } = await ask({});
    expect(api.get).toHaveBeenCalledTimes(1);
    expect(rows(body)).toEqual([["23:50", false]]);
    expect(body.lastDeparture).toBeUndefined();
  });
});
