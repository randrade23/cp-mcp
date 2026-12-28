import { serve } from "@hono/node-server";
import type { Hono } from "hono";

/** Serves the app on HOST and PORT (default 127.0.0.1:8787). */
export function startApi(app: Hono): void {
  const port = Number(process.env.PORT ?? 8787);
  const hostname = process.env.HOST ?? "127.0.0.1";
  serve({ fetch: app.fetch, port, hostname }, (info) => {
    console.log(`cp api listening on http://${info.address}:${info.port}`);
  });
}
