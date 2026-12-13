// SPDX-License-Identifier: AGPL-3.0-only
// Shapes of the public API responses the web app reads (api/openapi.yaml).

export interface Me {
  id: string;
  username: string;
  displayName: string;
  role: "admin" | "member" | "supervised";
}

export interface Meta {
  displayName: string;
  serverVersion: string;
  signInMethods: ("passkey" | "password" | "oidc")[];
  aiConversationConfigured: boolean;
  sourceCodeUrl: string;
}

export interface FieldError {
  path: string;
  code: string;
}

/** An API error (RFC 9457 problem details with Lore's stable `code`). */
export interface Problem {
  status: number;
  code: string;
  title: string;
  detail?: string;
  fields?: FieldError[];
  /** From the `Retry-After` header: how long a refusal lasts (rate limits and the sign-in lock). */
  retryAfterSeconds?: number;
}
