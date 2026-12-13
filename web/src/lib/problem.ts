// SPDX-License-Identifier: AGPL-3.0-only
// Every refusal the server returns is shown as a plain message (WEB-8; error mapping, web-app section 6.4).
import { fieldMessage, messages } from "#lib/messages.ts";
import type { Problem } from "#lib/types.ts";

const byCode: Record<string, string> = {
  "server.unavailable": "Lore can't be reached right now. Try again in a moment.",
  "server.internal": "Something went wrong on the server. Try again; if it keeps happening, tell your admin.",
  "auth.cross-origin": "This form was sent from another site, so it was refused. Open Lore directly and try again.",
  "setup.complete": "Setup is already complete. Sign in instead.",
  "validation.invalid": "Check the fields marked below.",
};

/** The message for a problem: Lore's own wording where it has one, otherwise the server's. */
export function problemMessage(p: Problem): string {
  if (p.code === "rate.limited") return messages.tryAgainIn(p.retryAfterSeconds);
  return byCode[p.code] ?? p.detail ?? p.title;
}

/** Field errors keyed by field name, in the reader's words. */
export function fieldErrors(p: Problem): Record<string, string> {
  const out: Record<string, string> = {};
  for (const f of p.fields ?? []) out[f.path] ??= fieldMessage(f.path, f.code);
  return out;
}
