// SPDX-License-Identifier: AGPL-3.0-only
// The HTTP pipeline: request id, client address, rate limit, security headers, route match, the guard,
// body limits, the handler, problem-shaped errors and one structured log line per request.
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { BlockList } from "node:net";
import type { Clock, Ids } from "../determinism.ts";
import type { Logger } from "../log/logger.ts";
import { bookNotFound } from "../access/books.ts";
import type { LiveStreams } from "../auth/live.ts";
import { sameSecret } from "../auth/tokens.ts";
import { clientAddress, limitAddress, trusted as isTrusted } from "./client-ip.ts";
import { ProblemError, problems } from "./problem.ts";
import type { RateLimiter } from "./rate-limit.ts";
import type { WebApp, WebRequestInfo } from "../web/mount.ts";
import { authorize, type Principal, type Reply, type RequestContext, type Router } from "./router.ts";

export interface HttpOptions {
  router: Router;
  log: Logger;
  clock: Clock;
  ids: Ids;
  trustedProxies: BlockList;
  maxBodyBytes: number;
  rateLimiter: RateLimiter;
  limits: { perAddressPerMinute: number; perUserPerMinute: number };
  /** Reads the session or token and returns who is calling. */
  authenticate: (req: IncomingMessage) => Promise<Principal | null> | Principal | null;
  /** Until first-run setup completes, only routes marked `beforeSetup` are served (SRV-15). */
  setupComplete: () => boolean;
  /** The book access rule (SRV-37), applied to every route with a `{bookId}` parameter. */
  canAccessBook: (userId: string, bookId: string) => boolean;
  /** The public URL's origin, which unsafe browser requests must come from (SRV-27). */
  publicOrigin: string;
  shutdown: AbortSignal;
  /** Called once, when a forwarded address arrives from a peer that is not a trusted proxy. */
  onUntrustedProxy?: (peer: string) => void;
  /** Open streams, so they end with their session. */
  streams: LiveStreams;
  /** The built web app, mounted for every path outside the API (WEB-O1). Absent in API-only tests. */
  web?: WebApp | null;
  /**
   * A per-process secret the web app's own API calls carry, with the browser's address, so throttles and
   * logs see the real client rather than loopback. It never leaves the process.
   */
  internalKey?: string;
  /** The loopback origin the web app's API calls go to. */
  apiOrigin?: () => string;
}

const internalKeyHeader = "x-lore-internal";
const internalAddressHeader = "x-lore-client-address";

/** Browser headers the web app forwards when it calls the API for a page request. */
const forwardedToApi = ["cookie", "origin", "sec-fetch-site", "user-agent", "accept-language"];

const safeMethods = new Set(["GET", "HEAD", "OPTIONS"]);

/**
 * CSRF rule (SRV-27): an unsafe request that does not carry a bearer token must come from the instance's
 * own origin, by `Origin`, or by `Sec-Fetch-Site: same-origin` when `Origin` is absent. Bearer requests
 * (native apps, workers) are exempt: browsers never attach them on their own. The rule covers public
 * routes too, so a foreign page cannot sign a browser in to an account of its choosing.
 */
export function crossOriginRefused(req: IncomingMessage, publicOrigin: string): boolean {
  if (safeMethods.has(req.method ?? "GET")) return false;
  if (/^Bearer\s/i.test(req.headers.authorization ?? "")) return false;
  const origin = req.headers.origin;
  if (typeof origin === "string") return origin !== publicOrigin;
  return req.headers["sec-fetch-site"] !== "same-origin";
}

/** Sent when the public URL is https (SRV-73). This host only: the parent domain may not be Lore's. */
const hsts = "max-age=31536000";

/**
 * The request's path and query. Only a plain path is served: a target the URL parser refuses, or one that
 * names a host (`//host/path`, which rules at a proxy would read differently), is not.
 */
export function requestTarget(target: string | undefined): URL {
  const raw = target ?? "/";
  let url: URL;
  try {
    url = new URL(raw.startsWith("/") ? `http://placeholder${raw}` : raw);
  } catch {
    throw problems.badTarget();
  }
  if (!/^https?:$/.test(url.protocol) || url.pathname.startsWith("//")) throw problems.badTarget();
  return url;
}

/** Security headers on every response (SRV-73). No inline scripts; frames only from the instance. */
export const securityHeaders: Record<string, string> = {
  "content-security-policy":
    "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data: blob:; font-src 'self'; connect-src 'self'; media-src 'self' blob:; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'self'",
  "x-content-type-options": "nosniff",
  // same-origin, not no-referrer: with no-referrer, browsers send `Origin: null` on form posts, which the
  // CSRF rule must refuse, and forms must work before scripts load (WEB-9, WEB-10).
  "referrer-policy": "same-origin",
  "x-frame-options": "SAMEORIGIN",
  "cross-origin-opener-policy": "same-origin",
  "cross-origin-resource-policy": "same-origin",
};

/** Routes that are never rate-limited and log at debug level (the container health check calls them). */
const quietPaths = new Set(["/healthz"]);

export function createHttpServer(opts: HttpOptions): Server {
  const warn = proxyWarning(opts);
  const server = createServer((req, res) => {
    warn(req);
    // The last resort: a request may fail, but never as an unhandled rejection, which would end the process.
    handle(opts, req, res).catch((e: unknown) => {
      opts.log.error("request failed", { code: "server.internal", error: e as Error });
      res.destroy();
    });
  });
  // Below common open-file limits in containers, so idle connections cannot use up every descriptor.
  server.maxConnections = 4000;
  server.keepAliveTimeout = 65_000; // longer than common proxy idle timeouts
  server.headersTimeout = 66_000;
  return server;
}

/**
 * Says once when a proxy that is not trusted sends forwarded addresses (SRV-8): every visitor then counts as
 * one address, so one stranger's failed sign-ins would lock everyone out.
 */
function proxyWarning(opts: HttpOptions): (req: IncomingMessage) => void {
  let said = false;
  return (req) => {
    if (said || req.headers["x-forwarded-for"] === undefined) return;
    const peer = clientAddress(req.socket.remoteAddress, undefined, opts.trustedProxies);
    if (isTrusted(opts.trustedProxies, peer)) return;
    said = true;
    opts.onUntrustedProxy?.(peer);
  };
}

async function handle(opts: HttpOptions, req: IncomingMessage, res: ServerResponse): Promise<void> {
  const started = process.hrtime.bigint();
  const requestId = opts.ids.hex(8);
  const givenKey = headerValue(req.headers[internalKeyHeader]);
  const internal = opts.internalKey !== undefined && givenKey !== undefined && sameSecret(givenKey, opts.internalKey);
  const address = internal
    ? (headerValue(req.headers[internalAddressHeader]) ?? "unknown")
    : clientAddress(req.socket.remoteAddress, headerValue(req.headers["x-forwarded-for"]), opts.trustedProxies);
  let url: URL | undefined;
  let routePattern = "(unmatched)";
  let principal: Principal | null = null;
  const log = opts.log.child({ requestId });
  for (const [k, v] of Object.entries(securityHeaders)) res.setHeader(k, v);
  if (opts.publicOrigin.startsWith("https:")) res.setHeader("strict-transport-security", hsts);
  res.setHeader("x-request-id", requestId);

  res.on("finish", () => {
    const durationMs = Number(process.hrtime.bigint() - started) / 1e6;
    const fields = {
      method: req.method,
      route: routePattern,
      status: res.statusCode,
      durationMs: Math.round(durationMs * 10) / 10,
      userId: principal?.kind === "user" ? principal.userId : null,
    };
    if (url !== undefined && quietPaths.has(url.pathname)) log.debug("request", fields);
    else log.info("request", fields);
  });

  try {
    if (opts.shutdown.aborted) throw problems.unavailable();
    const target = (url = requestTarget(req.url));
    // The web app's own API calls were counted when the page request came in.
    if (!quietPaths.has(target.pathname) && !internal) {
      const wait = opts.rateLimiter.hit(`addr:${limitAddress(address)}`, opts.limits.perAddressPerMinute);
      if (wait > 0) throw problems.rateLimited(wait);
    }
    if (opts.web?.owns(target.pathname)) {
      routePattern = "(web)";
      if (crossOriginRefused(req, opts.publicOrigin)) throw problems.crossOrigin();
      if (Number(req.headers["content-length"] ?? "0") > opts.maxBodyBytes)
        throw problems.bodyTooLarge(opts.maxBodyBytes);
      await opts.web.handle(req, res, { clientAddress: address, api: apiCaller(opts, req, address), log });
      return;
    }
    const match = opts.router.match(req.method ?? "GET", target.pathname);
    if (!match) throw problems.notFound();
    if ("allow" in match) throw problems.methodNotAllowed(match.allow);
    const { route, params } = match;
    routePattern = route.path;
    if (!route.beforeSetup && !opts.setupComplete()) throw problems.setupRequired();
    // The web app's own calls were checked as the page request they serve (above); see apiCaller.
    if (!internal && crossOriginRefused(req, opts.publicOrigin)) throw problems.crossOrigin();

    principal = await opts.authenticate(req);
    authorize(route.access, principal);
    // Book-scoped routes: a book the user cannot access does not exist for them (SRV-37, P2).
    const checkBook = (who: Principal | null): void => {
      if (params["bookId"] !== undefined && who?.kind === "user") {
        if (!opts.canAccessBook(who.userId, params["bookId"])) throw bookNotFound();
      }
    };
    checkBook(principal);
    if (principal?.kind === "user") {
      const wait = opts.rateLimiter.hit(`user:${principal.userId}`, opts.limits.perUserPerMinute);
      if (wait > 0) throw problems.rateLimited(wait);
    }

    const limit = route.maxBodyBytes ?? opts.maxBodyBytes;
    let bodyPromise: Promise<unknown> | undefined;
    const ctx: RequestContext = {
      req,
      res,
      url: target,
      params,
      requestId,
      clientAddress: address,
      principal,
      route: route.path,
      log: log.child({ route: route.path }),
      body: () =>
        (bodyPromise ??= readJsonBody(req, limit).then(async (v) => {
          await ctx.recheck();
          return v;
        })),
      recheck: async () => {
        if (route.access === "public") return;
        const now = await opts.authenticate(req);
        authorize(route.access, now);
        checkBook(now);
        ctx.principal = now;
      },
      streamSignal: () =>
        ctx.principal?.kind === "user"
          ? AbortSignal.any([opts.shutdown, opts.streams.add(ctx.principal, res)])
          : opts.shutdown,
      shutdown: opts.shutdown,
    };
    // Refuse an oversized body before reading it (SRV-74).
    const declared = Number(req.headers["content-length"] ?? "0");
    if (declared > limit) throw problems.bodyTooLarge(limit);

    const reply = await route.handler(ctx);
    if (!("streamed" in reply)) send(res, reply, req.method === "HEAD");
  } catch (e) {
    const problem = e instanceof ProblemError ? e : problems.internal();
    if (!(e instanceof ProblemError) && res.destroyed) {
      // The client went away mid-request: nothing failed here, and strangers must not fill the error log.
      log.debug("request aborted", { route: routePattern });
      return;
    }
    if (!(e instanceof ProblemError)) {
      log.error("unhandled error", { code: "server.internal", route: routePattern, error: e as Error });
    }
    if (res.headersSent) {
      res.end();
      return;
    }
    for (const [k, v] of Object.entries(problem.headers)) res.setHeader(k, v);
    // A refused body is left unread: close the connection rather than keep a half-sent upload alive.
    if (problem.status === 413 || problem.status === 507) res.setHeader("connection", "close");
    res.statusCode = problem.status;
    res.setHeader("content-type", "application/problem+json");
    res.setHeader("cache-control", "no-store");
    res.end(JSON.stringify(problem.toProblem(requestId)));
  }
}

function send(res: ServerResponse, reply: Exclude<Reply, { streamed: true }>, head: boolean): void {
  for (const [k, v] of Object.entries(reply.headers ?? {})) res.setHeader(k, v);
  res.statusCode = reply.status;
  if (!res.hasHeader("cache-control")) res.setHeader("cache-control", "no-store");
  if ("json" in reply) {
    res.setHeader("content-type", "application/json; charset=utf-8");
    res.end(head ? undefined : JSON.stringify(reply.json));
  } else if ("text" in reply) {
    if (!res.hasHeader("content-type")) res.setHeader("content-type", "text/plain; charset=utf-8");
    res.end(head ? undefined : reply.text);
  } else {
    res.end();
  }
}

/** POST routes that only read, which a page load (a safe request) may call. */
const readOnlyPosts = new Set(["/api/v1/auth/links/inspect"]);

/**
 * Calls the public API over loopback as the browser behind `req` (WEB-1). These calls skip the CSRF rule,
 * which the page request itself passed; so a safe page request (a page load) may make only safe calls and
 * the read-only POSTs above. Anything that changes state needs an unsafe page request (a form post).
 */
function apiCaller(opts: HttpOptions, req: IncomingMessage, address: string): WebRequestInfo["api"] {
  const outerSafe = safeMethods.has(req.method ?? "GET");
  return (path, init = {}) => {
    if (!path.startsWith("/api/")) return Promise.reject(new Error(`not an API path: ${path}`));
    const method = (init.method ?? "GET").toUpperCase();
    if (outerSafe && !safeMethods.has(method) && !(method === "POST" && readOnlyPosts.has(path))) {
      return Promise.reject(new Error(`a page load may not call ${method} ${path}`));
    }
    const headers = new Headers(init.headers);
    for (const name of forwardedToApi) {
      const v = headerValue(req.headers[name]);
      if (v !== undefined && !headers.has(name)) headers.set(name, v);
    }
    if (opts.internalKey !== undefined) {
      headers.set(internalKeyHeader, opts.internalKey);
      headers.set(internalAddressHeader, address);
    }
    return fetch(new URL(path, opts.apiOrigin?.() ?? opts.publicOrigin), { ...init, headers, redirect: "manual" });
  };
}

function headerValue(v: string | string[] | undefined): string | undefined {
  return Array.isArray(v) ? v.join(",") : v;
}

async function readJsonBody(req: IncomingMessage, limit: number): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > limit) throw problems.bodyTooLarge(limit);
    chunks.push(chunk as Buffer);
  }
  if (size === 0) return undefined;
  const type = req.headers["content-type"] ?? "";
  if (!/^application\/(.+\+)?json\b/i.test(type)) throw problems.unsupportedMediaType();
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw problems.validation([], "The body is not valid JSON.");
  }
}
