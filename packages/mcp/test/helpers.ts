import { vi } from "vitest";
import type { ApiClient } from "../src/api-client.js";

export const TOOLS = ["find_stations", "find_stations_near", "get_station_board", "get_train_status", "list_stations", "search_trains"];

export function fakeApi() {
  return { get: vi.fn(async (path: string) => ({ path })), fetch: vi.fn() } as unknown as ApiClient & { get: ReturnType<typeof vi.fn> };
}
