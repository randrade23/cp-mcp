import { type CpGatewayConfig, DEFAULT_TRAVEL_API_URL } from "../src/cp/config.js";

/** Dummy gateway config for tests. The real keys are loaded from cp.pt at runtime. */
export const TEST_CONFIG: CpGatewayConfig = {
  services: { travel: { url: DEFAULT_TRAVEL_API_URL, key: "test-travel-key" } },
  connectId: "test-connect-id",
  connectSecret: "test-connect-secret",
};
