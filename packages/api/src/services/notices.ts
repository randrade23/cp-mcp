/**
 * Notices added by hand: anything riders must know that CP's own data may not say, from one instant to another
 * (a strike, a closure). Answers about a date the period touches carry the text until it ends; then it disappears by
 * itself. A notice only informs: it changes no time and removes no train. `period` has the same shape in the servers of
 * the other operators.
 */
import { addDays, isLisbonDateTime, lisbonToEpoch } from "../lib/time.js";
import { NOTICES } from "./notices-data.js";

export interface Notice {
  id: string;
  /** Where it was announced. */
  sourceUrl: string;
  /** "YYYY-MM-DD" */
  publishedAt: string;
  /** Portuguese, in our own words. */
  text: string;
  /** The same in English, also in our own words. Names of lines, stations and places stay as they are. */
  textEn: string;
  /** Lisbon wall-clock times, "YYYY-MM-DDTHH:mm": from `from` up to, not including, `until`. */
  period: { from: string; until: string };
}

/** What answers carry. CP's own messages have only `text`, in Portuguese. */
export type NoticeRef = Pick<Notice, "text"> & Partial<Pick<Notice, "textEn" | "sourceUrl" | "publishedAt">>;

/** transportai shows no more of a CP notice than this. */
export const MAX_TEXT = 200;

/** Throws on anything malformed, unknown keys included: a typo must not silently hide a notice. */
export function validateNotices(list: readonly Notice[]): void {
  const ids = new Set<string>();
  const check = (ok: unknown, what: string) => {
    if (!ok) throw new Error(`Invalid service notice: ${what}`);
  };
  const keys = (o: object, allowed: readonly string[], where: string) => {
    for (const k of Object.keys(o)) check(allowed.includes(k), `unknown key "${k}" in ${where}`);
  };
  for (const n of list) {
    keys(n, ["id", "sourceUrl", "publishedAt", "text", "textEn", "period"], n.id);
    check(n.id && !ids.has(n.id), `missing or repeated id "${n.id}"`);
    ids.add(n.id);
    check(URL.canParse(n.sourceUrl) && n.sourceUrl.startsWith("https://"), `${n.id}: sourceUrl`);
    check(isLisbonDateTime(`${n.publishedAt}T00:00`), `${n.id}: publishedAt`);
    check(n.text.trim() && n.text.length <= MAX_TEXT, `${n.id}: text must have 1 to ${MAX_TEXT} characters`);
    check(n.textEn?.trim() && n.textEn.length <= MAX_TEXT, `${n.id}: textEn must have 1 to ${MAX_TEXT} characters`);
    check(n.period, `${n.id}: no period`);
    keys(n.period, ["from", "until"], `${n.id} period`);
    const { from, until } = n.period;
    check(isLisbonDateTime(from) && isLisbonDateTime(until) && from < until, `${n.id}: period`);
  }
}

validateNotices(NOTICES);

const epoch = (local: string) => lisbonToEpoch(local.slice(0, 10), local.slice(11));
const PERIODS = NOTICES.map((n) => ({ ref: { text: n.text, textEn: n.textEn, sourceUrl: n.sourceUrl, publishedAt: n.publishedAt }, from: epoch(n.period.from), until: epoch(n.period.until) }));

/** The notices whose period touches one of these dates and is not over at `now`. */
export function noticesFor(dates: readonly string[], now: number): NoticeRef[] {
  return PERIODS.filter((p) => p.until > now && dates.some((d) => p.from < lisbonToEpoch(addDays(d, 1), "00:00") && p.until > lisbonToEpoch(d, "00:00"))).map((p) => p.ref);
}

/** Ours first, then CP's own messages, each text once. */
export function withNotices<T extends { notices: NoticeRef[] }>(answer: T, dates: readonly string[], now: number): T {
  const ours = noticesFor(dates, now);
  return { ...answer, notices: [...ours, ...answer.notices.filter((n) => !ours.some((o) => o.text === n.text))] };
}
