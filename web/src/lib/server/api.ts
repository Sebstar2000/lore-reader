// SPDX-License-Identifier: AGPL-3.0-only
// The web app's one way to its data: the public API (WEB-1). Inside the Lore server, page requests carry a
// caller that reaches the API on loopback as the browser that asked. Under `vite dev` there is no Lore
// server around the app, so calls go to LORE_DEV_API_URL with the browser's headers forwarded.
import type { RequestEvent } from "@sveltejs/kit";
import type { Problem } from "#lib/types.ts";

export type ApiResult<T> = { ok: true; status: number; data: T } | { ok: false; status: number; problem: Problem };

const forwarded = ["cookie", "origin", "sec-fetch-site", "user-agent", "accept-language"];

function devCaller(event: RequestEvent): (path: string, init?: RequestInit) => Promise<Response> {
  const base = process.env["LORE_DEV_API_URL"] ?? "http://localhost:3000";
  return (path, init = {}) => {
    const headers = new Headers(init.headers);
    for (const name of forwarded) {
      const v = event.request.headers.get(name);
      if (v !== null && !headers.has(name)) headers.set(name, v);
    }
    return fetch(new URL(path, base), { ...init, headers, redirect: "manual" });
  };
}

/**
 * Call the API for this request. Cookies the API sets are passed on to the browser. The server checked the
 * page request's origin (SRV-27) and does not check these calls again, so page loads only read: anything
 * that changes state happens in a form action, which runs only for a checked POST.
 */
export async function api<T>(
  event: RequestEvent,
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE",
  path: string,
  body?: unknown,
  headers: Record<string, string> = {},
): Promise<ApiResult<T>> {
  const init: RequestInit = { method, headers: { ...headers, accept: "application/json" } };
  if (body !== undefined) {
    init.body = JSON.stringify(body);
    init.headers = { ...init.headers, "content-type": "application/json" };
  }
  return send<T>(event, path, init);
}

/** Send a file's bytes as the request body (book uploads and covers, when scripts are off). */
export async function apiRaw<T>(
  event: RequestEvent,
  method: "POST" | "PUT",
  path: string,
  bytes: Uint8Array,
  contentType: string,
): Promise<ApiResult<T>> {
  return send<T>(event, path, {
    method,
    headers: { accept: "application/json", "content-type": contentType },
    body: bytes as BodyInit,
  });
}

/**
 * A cookie header made from the cookies the API set during this request, so a call made right after
 * signing in (the sample book after setup) acts as the new session rather than as the browser's old one.
 */
export function cookiesSetSoFar(event: RequestEvent): Record<string, string> {
  const pairs = event.locals.setCookies.map((c) => c.split(";")[0]?.trim() ?? "").filter((c) => c.includes("="));
  return pairs.length > 0 ? { cookie: pairs.join("; ") } : {};
}

async function send<T>(event: RequestEvent, path: string, init: RequestInit): Promise<ApiResult<T>> {
  const call = event.platform?.api ?? devCaller(event);
  let res: Response;
  try {
    res = await call(path, init);
  } catch {
    return { ok: false, status: 503, problem: unreachable };
  }
  event.locals.setCookies.push(...res.headers.getSetCookie());
  const text = await res.text();
  const json: unknown = text === "" ? undefined : JSON.parse(text);
  if (res.ok) return { ok: true, status: res.status, data: json as T };
  const problem: Problem =
    json && typeof json === "object" && "code" in json
      ? (json as Problem)
      : { status: res.status, code: "server.unavailable", title: "Unavailable" };
  const retryAfter = Number(res.headers.get("retry-after"));
  if (Number.isFinite(retryAfter) && retryAfter > 0) problem.retryAfterSeconds = retryAfter;
  return { ok: false, status: res.status, problem };
}

const unreachable: Problem = { status: 503, code: "server.unavailable", title: "The server can't be reached" };
