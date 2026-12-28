import { afterEach, describe, expect, it, vi } from "vitest";
import { conflict, CP_SERVICES, CpClient, createApp, createConfigLoader } from "../src/index.js";

afterEach(() => vi.unstubAllEnvs());

const FE_CONFIG = { travelApiKey: "tk", otherApiKey: "ok", otherApiUrl: "https://cp.test/other", xcck: "id", xccs: "secret" };
const loader = (fe: object, services?: Record<string, string>) =>
  createConfigLoader((async () => new Response(JSON.stringify(fe))) as unknown as typeof fetch, services);

describe("another project's own routes", () => {
  const app = (deps: { cp?: CpClient; apiToken?: string } = {}) =>
    createApp({
      ...deps,
      extend: (a, { cp }) => {
        a.get("/extra", async (c) => c.json(await cp.json("other", "/thing", { headers: { "x-own": "1" } })));
        a.get("/taken", () => {
          throw conflict("TAKEN", "Already taken.");
        });
      },
    });

  it("sit behind the token and get the app's error answers", async () => {
    expect((await app({ apiToken: "s" }).request("/taken")).status).toBe(401);
    const res = await app({ apiToken: "s" }).request("/taken", { headers: { authorization: "Bearer s" } });
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: { code: "TAKEN", message: "Already taken." } });
  });

  it("call another of CP's services through the same client", async () => {
    const fetchImpl = vi.fn(async () => new Response('{"ok":true}'));
    const cp = new CpClient(fetchImpl as unknown as typeof fetch, loader(FE_CONFIG, { ...CP_SERVICES, other: "https://default.test" }));
    expect(await (await app({ cp }).request("/extra")).json()).toEqual({ ok: true });
    expect(fetchImpl).toHaveBeenCalledWith(
      "https://cp.test/other/thing",
      expect.objectContaining({ headers: expect.objectContaining({ "X-Api-Key": "ok", "x-cp-connect-id": "id", "x-own": "1" }) }),
    );
  });
});

describe("gateway config", () => {
  it("needs only the listed services' keys, and env vars win", async () => {
    vi.stubEnv("CP_TRAVEL_API_KEY", "from-env");
    const { services } = await loader(FE_CONFIG)();
    expect(services).toEqual({ travel: { url: CP_SERVICES.travel, key: "from-env" } });
  });

  it("names every missing value", async () => {
    await expect(loader({ xcck: "id" }, { ...CP_SERVICES, other: "https://default.test" })()).rejects.toMatchObject({
      code: "CP_CONFIG_UNAVAILABLE",
      message: expect.stringContaining("CP_TRAVEL_API_KEY, CP_OTHER_API_KEY, CP_CONNECT_SECRET"),
    });
  });
});
