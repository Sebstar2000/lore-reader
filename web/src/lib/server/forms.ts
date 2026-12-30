// SPDX-License-Identifier: AGPL-3.0-only
// Helpers for the account forms, which work before scripts load (WEB-9 to WEB-11).
import { fail, type ActionFailure } from "@sveltejs/kit";
import { fieldErrors, problemMessage } from "#lib/problem.ts";
import type { Problem } from "#lib/types.ts";

export interface FormFailure {
  message: string;
  fields: Record<string, string>;
  /** What the reader typed, to fill the form again. Never passwords or link tokens. */
  values: Record<string, string>;
}

/** Read named text fields from the posted form. */
export async function readForm(request: Request, names: string[]): Promise<Record<string, string>> {
  const data = await request.formData();
  const out: Record<string, string> = {};
  for (const n of names) {
    const v = data.get(n);
    out[n] = typeof v === "string" ? v : "";
  }
  return out;
}

/** Keep only the fields that are safe to send back to the page. */
export function keep(values: Record<string, string>, names: string[]): Record<string, string> {
  return Object.fromEntries(names.map((n) => [n, values[n] ?? ""]));
}

export function failWith(p: Problem, values: Record<string, string>): ActionFailure<FormFailure> {
  return fail(p.status >= 400 && p.status < 600 ? p.status : 400, {
    message: problemMessage(p),
    fields: fieldErrors(p),
    values,
  });
}

/** Optional text fields are sent only when filled in. */
export function optional(v: string | undefined): string | undefined {
  const t = v?.trim();
  return t ? t : undefined;
}

/** A same-site path to return to after sign-in; anything else goes to the library. */
export function safeNext(next: string | null): string {
  if (!next?.startsWith("/")) return "/";
  // Browsers drop tabs and newlines and read `\` as `/`, so ask the URL parser where the path really goes.
  const here = "http://lore.invalid";
  const url = URL.parse(next, here);
  return url?.origin === here && !url.pathname.startsWith("//") ? url.pathname + url.search + url.hash : "/";
}
