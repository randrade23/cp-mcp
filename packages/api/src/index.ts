/** What another project can import to run this API with routes of its own (see README, "Extend it"). */
export { createApp, dateParam, parseDate, validationHook, type AppDeps, type AppServices } from "./app.js";
export { CpApiError, CpClient, type CpRequestOptions } from "./cp/client.js";
export { CP_SERVICES, createConfigLoader, DEFAULT_TRAVEL_API_URL, type ConfigLoader, type CpGatewayConfig } from "./cp/config.js";
export type { CpCodeName, CpMessage } from "./cp/types.js";
export { AppError, badRequest, conflict, notFound, unprocessable } from "./lib/errors.js";
export { normalize, parseEuro } from "./lib/text.js";
export { epochToLisbonIso, lisbonToEpoch, minutesOfDay } from "./lib/time.js";
export { RealtimeService } from "./services/realtime.js";
export type { Station } from "./services/stations.js";
export { startApi } from "./start.js";
