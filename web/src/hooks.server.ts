// SPDX-License-Identifier: AGPL-3.0-only
// Every page request: who is signed in (from the API, never browser storage), first-run setup first, and no
// page outside the public list renders without a session (WEB-I6; architecture section 8).
import type { Handle } from "@sveltejs/kit/hooks";
import { api } from "#lib/server/api.ts";
import { messages } from "#lib/messages.ts";
import { publicRoutes } from "#lib/routes.ts";
import type { Me } from "#lib/types.ts";

function redirectTo(location: string): Response {
  return new Response(null, { status: 303, headers: { location, "cache-control": "no-store" } });
}

export const handle: Handle = async ({ event, resolve }) => {
  event.locals.setCookies = [];
  event.locals.user = null;
  const route = event.route.id;
  const me = await api<Me>(event, "GET", "/api/v1/me");
  if (me.ok) {
    event.locals.user = me.data;
  } else if (me.problem.code === "setup.required") {
    // Until an admin exists, setup is the only page (WEB-9, SRV-15).
    if (route !== "/setup") return redirectTo("/setup");
  } else if (me.status !== 401) {
    // The API is down or refusing: show the error page rather than a sign-in loop.
    if (route === null || !publicRoutes.has(route)) {
      return new Response("Lore can't be reached right now. Try again in a moment.", {
        status: 503,
        headers: { "content-type": "text/plain; charset=utf-8", "retry-after": "5" },
      });
    }
  }
  if (!event.locals.user && (route === null || !publicRoutes.has(route))) {
    const next = event.url.pathname + event.url.search;
    return redirectTo(next === "/" ? "/sign-in" : `/sign-in?next=${encodeURIComponent(next)}`);
  }

  // Admin pages are for admins (the layout checks page loads; form actions run before any load, so they
  // are refused here too). The API checks every call again (SRV-34).
  if (route?.startsWith("/admin") && event.locals.user?.role !== "admin" && event.request.method !== "GET") {
    return new Response(messages.forbidden, {
      status: 403,
      headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" },
    });
  }

  const response = await resolve(event);
  for (const c of event.locals.setCookies) response.headers.append("set-cookie", c);
  // Pages carry per-user data: never cached (SRV-73 covers API responses the same way).
  if (!response.headers.has("cache-control")) response.headers.set("cache-control", "no-store");
  return response;
};
