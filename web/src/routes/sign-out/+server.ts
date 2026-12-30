// SPDX-License-Identifier: AGPL-3.0-only
import { api } from "#lib/server/api.ts";
import type { RequestHandler } from "./$types";

export const POST: RequestHandler = async (event) => {
  await api(event, "POST", "/api/v1/auth/sign-out");
  // Covers and book images are cached for the account that is leaving (P7).
  const headers = new Headers({ location: "/sign-in", "cache-control": "no-store", "clear-site-data": '"cache"' });
  for (const c of event.locals.setCookies) headers.append("set-cookie", c);
  event.locals.setCookies = [];
  return new Response(null, { status: 303, headers });
};
