/**
 * Runtime configuration for the CP API gateway.
 *
 * The cp.pt SPA loads its gateway URLs and (public) client keys from
 * https://www.cp.pt/fe-config.json at startup. We do the same, so the keys
 * are never stored in this repo and key rotations on CP's side don't break us.
 * Env vars override individual values; if fe-config.json is unreachable, all
 * three keys must be supplied through env vars.
 */

import { AppError } from "../lib/errors.js";
import { errorMeta } from "../lib/log.js";

export interface CpGatewayConfig {
  travelApiUrl: string;
  travelApiKey: string;
  connectId: string;
  connectSecret: string;
}

interface FeConfig {
  travelApiUrl?: string;
  travelApiKey?: string;
  xcck?: string;
  xccs?: string;
}

const FE_CONFIG_URL = process.env.CP_FE_CONFIG_URL ?? "https://www.cp.pt/fe-config.json";
const CONFIG_TTL_MS = 6 * 60 * 60 * 1000;

export const DEFAULT_TRAVEL_API_URL = "https://api-gateway.cp.pt/cp/services/travel-api";

const ENV_KEYS = {
  travelApiKey: "CP_TRAVEL_API_KEY",
  connectId: "CP_CONNECT_ID",
  connectSecret: "CP_CONNECT_SECRET",
} as const;

function resolve(fe: FeConfig, feError?: unknown): CpGatewayConfig {
  const env = process.env;
  const partial = {
    travelApiUrl: env.CP_TRAVEL_API_URL ?? fe.travelApiUrl ?? DEFAULT_TRAVEL_API_URL,
    travelApiKey: env.CP_TRAVEL_API_KEY ?? fe.travelApiKey,
    connectId: env.CP_CONNECT_ID ?? fe.xcck,
    connectSecret: env.CP_CONNECT_SECRET ?? fe.xccs,
  };
  const missing = (Object.keys(ENV_KEYS) as (keyof typeof ENV_KEYS)[]).filter((k) => !partial[k]).map((k) => ENV_KEYS[k]);
  if (missing.length > 0) {
    const why = feError ? `could not load ${FE_CONFIG_URL} (${String(feError)})` : `${FE_CONFIG_URL} is missing some keys`;
    throw new AppError(503, "CP_CONFIG_UNAVAILABLE", `CP gateway config unavailable: ${why}. Set ${missing.join(", ")} to run without it.`);
  }
  return partial as CpGatewayConfig;
}

export type ConfigLoader = () => Promise<CpGatewayConfig>;

export function createConfigLoader(fetchImpl: typeof fetch = fetch): ConfigLoader {
  let cached: { value: CpGatewayConfig; at: number } | undefined;
  let inflight: Promise<CpGatewayConfig> | undefined;

  async function load(): Promise<CpGatewayConfig> {
    let fe: FeConfig = {};
    let feError: unknown;
    try {
      const res = await fetchImpl(FE_CONFIG_URL, { signal: AbortSignal.timeout(10_000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      fe = (await res.json()) as FeConfig;
    } catch (err) {
      feError = err;
      console.warn(`[cp-config] could not load the CP front-end config (${errorMeta(err).name}); falling back to env vars`);
    }
    return resolve(fe, feError);
  }

  return async () => {
    if (cached && Date.now() - cached.at < CONFIG_TTL_MS) return cached.value;
    inflight ??= load().finally(() => {
      inflight = undefined;
    });
    const value = await inflight;
    cached = { value, at: Date.now() };
    return value;
  };
}
