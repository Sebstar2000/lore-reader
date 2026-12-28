// SPDX-License-Identifier: AGPL-3.0-only
// Problem-details errors (SRV-60, section 6.2): a stable dotted `code`, never a stack trace or an
// internal message. Codes are documented in the OpenAPI description and in api/errors.md.

/** Where error codes are documented. */
export const errorDocsBase = "https://github.com/Sebstar2000/lore-reader/blob/main/api/errors.md#";

export interface FieldError {
  path: string;
  code: string;
}

export interface Problem {
  type: string;
  title: string;
  status: number;
  code: string;
  detail?: string;
  requestId?: string;
  fields?: FieldError[];
}

export class ProblemError extends Error {
  readonly status: number;
  readonly code: string;
  readonly title: string;
  readonly detail: string | undefined;
  readonly fields: FieldError[] | undefined;
  readonly headers: Record<string, string>;
  /** Extra members for the problem object (for example the existing book's id on a duplicate). */
  extensions: Record<string, unknown> | undefined;

  constructor(
    status: number,
    code: string,
    title: string,
    detail?: string,
    fields?: FieldError[],
    headers: Record<string, string> = {},
  ) {
    super(`${code}: ${title}`);
    this.name = "ProblemError";
    this.status = status;
    this.code = code;
    this.title = title;
    this.detail = detail;
    this.fields = fields;
    this.headers = headers;
  }

  toProblem(requestId: string): Problem {
    return {
      type: errorDocsBase + this.code.replace(/\./g, "-"),
      title: this.title,
      status: this.status,
      code: this.code,
      ...(this.detail !== undefined ? { detail: this.detail } : {}),
      requestId,
      ...(this.fields && this.fields.length > 0 ? { fields: this.fields } : {}),
      ...(this.extensions ?? {}),
    };
  }
}

export const problems = {
  badTarget: () => new ProblemError(400, "route.bad-target", "The request address is not valid"),
  notFound: () => new ProblemError(404, "route.not-found", "Not found"),
  methodNotAllowed: (allow: string[]) =>
    new ProblemError(405, "route.method-not-allowed", "Method not allowed", undefined, undefined, {
      allow: allow.join(", "),
    }),
  authRequired: () => new ProblemError(401, "auth.required", "Sign-in required"),
  forbidden: () => new ProblemError(403, "access.forbidden", "Not allowed"),
  validation: (fields: FieldError[], detail?: string) =>
    new ProblemError(400, "validation.invalid", "Invalid request", detail, fields),
  bodyTooLarge: (limit: number) =>
    new ProblemError(413, "validation.body-too-large", "Request body too large", `The limit is ${limit} bytes.`),
  unsupportedMediaType: () =>
    new ProblemError(415, "validation.unsupported-media-type", "Send JSON with Content-Type: application/json"),
  rateLimited: (retryAfterSeconds: number) =>
    new ProblemError(429, "rate.limited", "Too many requests", undefined, undefined, {
      "retry-after": String(retryAfterSeconds),
    }),
  idempotencyMismatch: () =>
    new ProblemError(
      422,
      "idempotency.mismatch",
      "Idempotency key reused",
      "This Idempotency-Key was used for a different request.",
    ),
  idempotencyInProgress: () =>
    new ProblemError(
      409,
      "idempotency.in-progress",
      "Request in progress",
      "A request with this Idempotency-Key is still running. Retry shortly.",
    ),
  setupRequired: () =>
    new ProblemError(
      503,
      "setup.required",
      "Setup required",
      "This instance has no admin yet. Open the setup URL printed in the server log.",
    ),
  crossOrigin: () =>
    new ProblemError(
      403,
      "auth.cross-origin",
      "Cross-origin request refused",
      "Unsafe requests must come from this instance's own pages, or carry a bearer token.",
    ),
  busy: (detail = "Too many sign-ins at once. Try again in a moment.") =>
    new ProblemError(503, "server.busy", "Busy", detail, undefined, {
      "retry-after": "5",
    }),
  internal: () => new ProblemError(500, "server.internal", "Internal error"),
  unavailable: () => new ProblemError(503, "server.unavailable", "Shutting down"),
};
