import { describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { CpClient } from "../src/cp/client.js";

// Any upstream call would fail the test: health endpoints must never reach CP.
const cp = new CpClient(
  async () => {
    throw new Error("upstream must not be called");
  },
  async () => {
    throw new Error("config must not be loaded");
  },
);

describe("health endpoints", () => {
  for (const path of ["/health", "/healthz"]) {
    it(`${path} returns ok without a token configured`, async () => {
      const res = await createApp({ cp }).request(path);
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ ok: true });
    });

    it(`${path} stays open when CP_API_TOKEN is set`, async () => {
      const res = await createApp({ cp, apiToken: "s3cret" }).request(path);
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ ok: true });
    });
  }

  it("still requires the token elsewhere", async () => {
    expect((await createApp({ cp, apiToken: "s3cret" }).request("/stations?query=x")).status).toBe(401);
  });
});
