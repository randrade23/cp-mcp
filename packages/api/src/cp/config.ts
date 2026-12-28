/**
 * Runtime configuration for the CP API gateway.
 *
 * The cp.pt SPA loads its gateway URLs and (public) client keys from
 * https://www.cp.pt/fe-config.json at startup. We do the same, so the keys
 * are never stored in this repo and key rotations on CP's side don't break us.
 * Env vars override individual values; if fe-config.json is unreachable, all
 * keys must be supplied through env vars.
 */

import { AppError } from "../lib/errors.js";
import { errorMeta } from "../lib/log.js";

export interface CpGatewayConfig {
  /** By service name, e.g. "travel". */
  services: Record<string, { url: string; key: string }>;
  connectId: string;
  connectSecret: string;
}

/** `<service>ApiUrl` and `<service>ApiKey` for each service, plus the shared `xcck` and `xccs`. */
type FeConfig = Record<string, string | undefined>;

const FE_CONFIG_URL = process.env.CP_FE_CONFIG_URL ?? "https://www.cp.pt/fe-config.json";
const CONFIG_TTL_MS = 6 * 60 * 60 * 1000;

export const DEFAULT_TRAVEL_API_URL = "https://api-gateway.cp.pt/cp/services/travel-api";

/**
 * The gateway services to load a URL and key for, with the URL to use when CP's file gives none. A project that calls
 * another of CP's services passes its own list to `createConfigLoader`; `CP_<SERVICE>_API_URL` and `_KEY` override.
 */
export const CP_SERVICES: Record<string, string> = { travel: DEFAULT_TRAVEL_API_URL };

function resolve(services: Record<string, string>, fe: FeConfig, feError?: unknown): CpGatewayConfig {
  const env = process.env;
  const missing: string[] = [];
  const required = (envName: string, feValue: string | undefined): string => {
    const value = env[envName] ?? feValue;
    if (!value) missing.push(envName);
    return value ?? "";
  };
  const config: CpGatewayConfig = {
    services: Object.fromEntries(
      Object.entries(services).map(([name, defaultUrl]) => {
        const prefix = `CP_${name.toUpperCase()}_API`;
        return [name, { url: env[`${prefix}_URL`] ?? fe[`${name}ApiUrl`] ?? defaultUrl, key: required(`${prefix}_KEY`, fe[`${name}ApiKey`]) }];
      }),
    ),
    connectId: required("CP_CONNECT_ID", fe.xcck),
    connectSecret: required("CP_CONNECT_SECRET", fe.xccs),
  };
  if (missing.length > 0) {
    const why = feError ? `could not load ${FE_CONFIG_URL} (${String(feError)})` : `${FE_CONFIG_URL} is missing some keys`;
    throw new AppError(503, "CP_CONFIG_UNAVAILABLE", `CP gateway config unavailable: ${why}. Set ${missing.join(", ")} to run without it.`);
  }
  return config;
}

export type ConfigLoader = () => Promise<CpGatewayConfig>;

export function createConfigLoader(fetchImpl: typeof fetch = fetch, services = CP_SERVICES): ConfigLoader {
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
    return resolve(services, fe, feError);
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
