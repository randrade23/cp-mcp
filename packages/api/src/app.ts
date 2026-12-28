import { zValidator } from "@hono/zod-validator";
import { Hono, type Context } from "hono";
import { routePath } from "hono/route";
import { z } from "zod";
import { CpApiError, CpClient } from "./cp/client.js";
import { AppError, badRequest } from "./lib/errors.js";
import { logRequestError } from "./lib/log.js";
import { isTime, resolveDate } from "./lib/time.js";
import { JourneyService } from "./services/journeys.js";
import { withNotices } from "./services/notices.js";
import { RealtimeService } from "./services/realtime.js";
import { StationDirectory } from "./services/stations.js";
import { TrainRouteResolver } from "./services/train-routes.js";

export interface AppDeps {
  cp?: CpClient;
  /** Optional shared secret; when set, requests must send `Authorization: Bearer <token>`. */
  apiToken?: string;
  /** Adds routes of another project's own, behind the same token, error answers and CP guard. */
  extend?: (app: Hono, services: AppServices) => void;
}

/** What an extension shares with the app's own routes. */
export interface AppServices {
  cp: CpClient;
  stations: StationDirectory;
  realtime: RealtimeService;
}

/** An optional date; pass the value to `parseDate`. */
export const dateParam = z.string().optional();
const timeParam = z
  .string()
  .refine(isTime, "Expected HH:mm")
  .optional();

/** For `zValidator`: answers 400 VALIDATION_ERROR. */
export const validationHook = (result: { success: boolean; error?: unknown }, c: Context) => {
  if (!result.success) {
    const issues = (result.error as z.ZodError).issues.map((i) => ({ path: i.path.join("."), message: i.message }));
    return c.json({ error: { code: "VALIDATION_ERROR", message: "Invalid request.", details: { issues } } }, 400);
  }
};

/** "today", "tomorrow" or YYYY-MM-DD as a date in Portugal; 400 INVALID_DATE otherwise. */
export function parseDate(input: string | undefined): string {
  try {
    return resolveDate(input);
  } catch (e) {
    throw badRequest("INVALID_DATE", (e as Error).message);
  }
}

export function createApp(deps: AppDeps = {}): Hono {
  const cp = deps.cp ?? new CpClient();
  const stations = new StationDirectory(cp);
  const realtime = new RealtimeService(cp);
  const trainRoutes = new TrainRouteResolver(stations, realtime);
  const journeys = new JourneyService(cp, (legs, date) => trainRoutes.routes(legs, date));

  const app = new Hono();

  const started = new WeakMap<Request, number>();
  app.use("*", async (c, next) => {
    started.set(c.req.raw, Date.now());
    await next();
  });
  // Server-side failures are logged as metadata only (see lib/log.ts); never the error object or the URL.
  const fail = (err: unknown, c: Context, status: number) => {
    logRequestError({ route: routePath(c), method: c.req.method, status, durationMs: Date.now() - (started.get(c.req.raw) ?? Date.now()), err });
  };

  app.onError((err, c) => {
    if (err instanceof AppError) {
      // CP_UNAVAILABLE is already logged once by the guard when the cool-down starts; not once per refused request.
      if (err.status >= 500 && err.code !== "CP_UNAVAILABLE") fail(err, c, err.status);
      const retryAfter = err.code === "CP_UNAVAILABLE" ? err.details?.retryAfterSeconds : undefined;
      if (typeof retryAfter === "number") c.header("Retry-After", String(retryAfter));
      return c.json({ error: { code: err.code, message: err.message, details: err.details } }, err.status);
    }
    if (err instanceof CpApiError) {
      fail(err, c, 502);
      return c.json({ error: { code: "UPSTREAM_ERROR", message: err.message, details: { cpError: err.code, cpStatus: err.httpStatus } } }, 502);
    }
    if (err instanceof Error && (err.name === "TimeoutError" || err.name === "AbortError")) {
      fail(err, c, 504);
      return c.json({ error: { code: "UPSTREAM_TIMEOUT", message: "CP did not answer in time." } }, 504);
    }
    fail(err, c, 500);
    return c.json({ error: { code: "INTERNAL", message: "Internal error." } }, 500);
  });

  // Registered before the token middleware: liveness probes stay open and never touch CP.
  app.get("/health", (c) => c.json({ ok: true }));
  app.get("/healthz", (c) => c.json({ ok: true }));

  if (deps.apiToken) {
    app.use("*", async (c, next) => {
      if (c.req.header("authorization") !== `Bearer ${deps.apiToken}`) {
        return c.json({ error: { code: "UNAUTHORIZED", message: "Missing or invalid bearer token." } }, 401);
      }
      await next();
    });
  }

  // ---- stations ----

  app.get(
    "/stations",
    zValidator("query", z.object({ query: z.string().min(1), limit: z.coerce.number().int().min(1).max(50).default(10) }), validationHook),
    async (c) => {
      const { query, limit } = c.req.valid("query");
      return c.json({ stations: await stations.search(query, limit) });
    },
  );

  app.get(
    "/stations/near",
    zValidator(
      "query",
      z.object({
        latitude: z.coerce.number().min(-90).max(90),
        longitude: z.coerce.number().min(-180).max(180),
        limit: z.coerce.number().int().min(1).max(20).default(5),
        max_distance_km: z.coerce.number().positive().optional(),
      }),
      validationHook,
    ),
    async (c) => {
      const q = c.req.valid("query");
      return c.json({ stations: await stations.nearest(q.latitude, q.longitude, { limit: q.limit, maxDistanceKm: q.max_distance_km }) });
    },
  );

  // Registered before /stations/:station/board; a path with one segment never collides with it.
  app.get("/stations/catalogue", async (c) => c.json(await stations.catalogue()));

  app.get(
    "/stations/:station/board",
    zValidator(
      "query",
      z.object({
        date: dateParam,
        direction: z.enum(["departures", "arrivals"]).default("departures"),
        after: timeParam,
        limit: z.coerce.number().int().min(1).max(200).optional(),
      }),
      validationHook,
    ),
    async (c) => {
      const q = c.req.valid("query");
      const station = await stations.resolve(c.req.param("station"));
      const day = parseDate(q.date);
      return c.json(withNotices(await realtime.board(station, day, q.direction, { after: q.after, limit: q.limit }), [day], Date.now()));
    },
  );

  // ---- trains ----

  app.get(
    "/trains/:number",
    zValidator("param", z.object({ number: z.coerce.number().int().positive() }), validationHook),
    zValidator("query", z.object({ date: dateParam }), validationHook),
    async (c) => {
      const { number } = c.req.valid("param");
      const day = parseDate(c.req.valid("query").date);
      return c.json(withNotices(await realtime.train(number, day), [day], Date.now()));
    },
  );

  // ---- journeys (timetable + prices) ----

  app.get(
    "/journeys",
    zValidator(
      "query",
      z.object({
        from: z.string().min(1),
        to: z.string().min(1),
        date: dateParam,
        returnDate: z.string().optional(),
        passengers: z.coerce.number().int().min(1).max(9).default(1),
        class: z.enum(["1", "2"]).optional(),
        services: z.string().optional(),
        after: timeParam,
        lang: z.enum(["PT", "EN"]).optional(),
      }),
      validationHook,
    ),
    async (c) => {
      const q = c.req.valid("query");
      const [from, to] = await Promise.all([stations.resolve(q.from), stations.resolve(q.to)]);
      const day = parseDate(q.date);
      const returnDay = q.returnDate ? parseDate(q.returnDate) : undefined;
      const found = await journeys.search({
        from,
        to,
        date: day,
        returnDate: returnDay,
        passengers: q.passengers,
        travelClass: q.class ? (Number(q.class) as 1 | 2) : undefined,
        services: q.services
          ?.split(",")
          .map((s) => s.trim().toUpperCase())
          .filter(Boolean),
        after: q.after,
        lang: q.lang,
      });
      return c.json(withNotices(found, returnDay ? [day, returnDay] : [day], Date.now()));
    },
  );

  deps.extend?.(app, { cp, stations, realtime });

  return app;
}
