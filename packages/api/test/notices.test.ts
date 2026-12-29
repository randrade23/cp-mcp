/** Notices kept by hand: where they show, and that they expire. On made-up notices, not the real data. */
import { afterEach, describe, expect, it, vi } from "vitest";
import { createApp } from "../src/app.js";
import { CpClient } from "../src/cp/client.js";
import { NOTICES } from "../src/services/notices-data.js";
import { MAX_TEXT, type Notice, validateNotices } from "../src/services/notices.js";
import * as network from "./made-up.js";
import { TEST_CONFIG } from "./test-config.js";

vi.mock("../src/services/notices-data.js", () => {
  const base = { sourceUrl: "https://example.org/n", publishedAt: "2026-12-18" };
  return {
    NOTICES: [
      { ...base, id: "strike", text: "Greve.", textEn: "Strike.", period: { from: "2026-12-31T20:00", until: "2027-01-01T06:00" } },
      { ...base, id: "works", text: "Obras.", textEn: "Works.", period: { from: "2027-01-01T00:00", until: "2027-01-03T00:00" } },
    ],
  };
});

/** CP's own messages, in its HTML; the second says what one of ours does. */
const messages = [{ text: "<p>Aviso da CP.</p>" }, { text: "<p>Obras.</p>" }];

function setup(at: string) {
  vi.useFakeTimers({ now: Date.parse(at), toFake: ["Date"] });
  const fetchImpl = (async (url: string) => {
    const path = String(url);
    const body = path.endsWith("/stations")
      ? network.stations()
      : path.endsWith("/trains")
        ? network.trains()
        : path.endsWith("/journeys")
          ? network.returnSearch()
          : path.includes("/trains/")
            ? network.runningTrain()
            : network.board();
    return Response.json(Array.isArray(body) ? body : { ...body, messages });
  }) as unknown as typeof fetch;
  const app = createApp({ cp: new CpClient(fetchImpl, async () => TEST_CONFIG) });
  return async (path: string) => {
    const res = await app.request(path);
    expect(res.status, path).toBe(200);
    return ((await res.json()) as { notices: unknown[] }).notices;
  };
}
afterEach(() => vi.useRealTimers());

const SEARCH = "/journeys?from=90-110&to=90-140";

const REF = { sourceUrl: "https://example.org/n", publishedAt: "2026-12-18" };
const STRIKE = { ...REF, text: "Greve.", textEn: "Strike." };
const WORKS = { ...REF, text: "Obras.", textEn: "Works." };
/** CP's own messages have no English text. */
const CP = { text: "Aviso da CP." };
const CP_WORKS = { text: "Obras." };

describe("notices kept by hand", () => {
  it("come before CP's own on searches, boards and trains of a date they touch, each text once", async () => {
    const get = setup("2026-12-28T12:00:00Z");
    for (const path of [SEARCH, "/stations/90-110/board?", "/trains/702?"]) {
      expect(await get(`${path}&date=2026-12-30`), path).toEqual([CP, CP_WORKS]);
      expect(await get(`${path}&date=2026-12-31`), path).toEqual([STRIKE, CP, CP_WORKS]);
      expect(await get(`${path}&date=2027-01-01`), path).toEqual([STRIKE, WORKS, CP]);
      expect(await get(`${path}&date=2027-01-02`), path).toEqual([WORKS, CP]);
    }
  });

  it("are on a search whose return date they touch", async () => {
    expect(await setup("2026-12-28T12:00:00Z")(`${SEARCH}&date=2026-12-30&returnDate=2026-12-31`)).toEqual([STRIKE, CP, CP_WORKS]);
  });

  it("expire at `until`, without a deploy", async () => {
    expect(await setup("2027-01-01T05:59:00Z")("/trains/702")).toContainEqual(STRIKE);
    expect(await setup("2027-01-01T06:00:00Z")("/trains/702")).not.toContainEqual(STRIKE);
  });
});

it("the real ones are valid, and fit what a block shows", async () => {
  const { NOTICES: real } = await vi.importActual<{ NOTICES: readonly Notice[] }>("../src/services/notices-data.js");
  expect(() => validateNotices(real)).not.toThrow();
  for (const n of real) expect(n.text.length, n.id).toBeLessThanOrEqual(MAX_TEXT);
});

it("refuses mistakes, unknown keys included", () => {
  const good = NOTICES[0]!;
  expect(() => validateNotices([good])).not.toThrow();
  for (const bad of [
    { sourceUrl: "nope" },
    { publishedAt: "2026-02-30" },
    { text: " " },
    { text: "x".repeat(201) },
    { textEn: undefined },
    { textEn: " " },
    { textEn: "x".repeat(201) },
    { period: undefined },
    { period: { ...good.period, until: good.period.from } },
    { period: { ...good.period, from: "2026-12-31" } },
    { period: { ...good.period, uncertain: true } },
    { expires: "2027-01-01" },
  ]) {
    expect(() => validateNotices([{ ...good, ...bad } as Notice]), JSON.stringify(bad)).toThrow("Invalid service notice");
  }
  expect(() => validateNotices([good, good])).toThrow("repeated id");
});
