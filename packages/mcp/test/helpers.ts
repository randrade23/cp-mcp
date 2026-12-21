import { vi } from "vitest";
import type { ApiClient } from "../src/api-client.js";

export const READ_ONLY_TOOLS = ["find_stations", "find_stations_near", "get_station_board", "get_train_status", "list_stations", "search_trains"];

export function fakeApi() {
  return {
    get: vi.fn(async (path: string) => ({ path })),
  } as unknown as ApiClient & { get: ReturnType<typeof vi.fn> };
}
