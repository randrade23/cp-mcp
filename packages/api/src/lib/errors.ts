import type { ContentfulStatusCode } from "hono/utils/http-status";

/** Errors our API returns to callers, mapped to HTTP status codes by the app. */
export class AppError extends Error {
  constructor(
    readonly status: ContentfulStatusCode,
    readonly code: string,
    message: string,
    readonly details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = "AppError";
  }
}

export const badRequest = (code: string, msg: string, details?: Record<string, unknown>) => new AppError(400, code, msg, details);
export const notFound = (code: string, msg: string, details?: Record<string, unknown>) => new AppError(404, code, msg, details);
export const conflict = (code: string, msg: string, details?: Record<string, unknown>) => new AppError(409, code, msg, details);
export const unprocessable = (code: string, msg: string, details?: Record<string, unknown>) => new AppError(422, code, msg, details);
