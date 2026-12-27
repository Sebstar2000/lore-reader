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
  "conversation.no-provider": "AI isn't set up on this Lore yet, so voices can't answer. Reading and notes still work.",
  "conversation.budget-exhausted":
    "This Lore's AI budget for the month is used up. An admin can raise it; it resets at the start of next month.",
  "conversation.turn-in-progress": "Wait for the current answer to finish, or stop it.",
  "conversation.input-too-long": "That message is too long. Shorten it and send it again.",
  "conversation.position-unresolvable":
    "The page you're on couldn't be found in this edition of the book. Reopen the book and ask again.",
  "conversation.collapsed":
    "That answer was written when you had read further. It comes back when you reach that point again.",
  "context.selection-outside-horizon":
    "They weren't there for that passage. Remove it and ask again, or start a new conversation with the book.",
  "conversation.voice-unavailable":
    "That voice isn't available where you are in the book. Start a new conversation with another.",
  "context.selection-outside-scope":
    "That passage isn't in the part you asked about. Remove the passage, or untick “Answer from this part only”.",
  "context.selection-outside-boundary":
    "That passage is past where you've read. Mark the book as read up to there first, or choose an earlier passage.",
};

/** The message for a problem: Lore's own wording where it has one, otherwise the server's. */
export function problemMessage(p: Problem): string {
  if (p.code === "rate.limited" || p.code === "conversation.rate-limited")
    return messages.tryAgainIn(p.retryAfterSeconds);
  return byCode[p.code] ?? p.detail ?? p.title;
}

/** Field errors keyed by field name, in the reader's words. */
export function fieldErrors(p: Problem): Record<string, string> {
  const out: Record<string, string> = {};
  for (const f of p.fields ?? []) out[f.path] ??= fieldMessage(f.path, f.code);
  return out;
}
