// SPDX-License-Identifier: AGPL-3.0-only
// The route table and the one guard (SRV-34, SRV-I1). Every route declares an access level; the server
// refuses to start if one does not. The guard runs before any handler.
import type { IncomingMessage, ServerResponse } from "node:http";
import type { Logger } from "../log/logger.ts";
import { problems } from "./problem.ts";

export const accessLevels = ["public", "user", "admin", "worker"] as const;
export type Access = (typeof accessLevels)[number];
export type Method = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

/** Who is calling, read from the database on every request (SRV-24, SRV-I2). */
export type Principal =
  | {
      kind: "user";
      userId: string;
      role: "admin" | "member" | "supervised";
      /** The session the request came with, and how it was presented. */
      sessionId?: string;
      via?: "cookie" | "device";
    }
  | { kind: "worker"; workerId: string };

export interface RequestContext {
  req: IncomingMessage;
  res: ServerResponse;
  url: URL;
  params: Record<string, string>;
  requestId: string;
  clientAddress: string;
  principal: Principal | null;
  /** The route's path pattern, for logs and idempotency records. */
  route: string;
  log: Logger;
  /** The JSON body, read once, within the size limit (SRV-74). */
  body(): Promise<unknown>;
  /**
   * Check again that the caller may do this, for a handler that reads the raw body itself; `body()` does it.
   * A slow body can outlast a sign-out, a demotion or the loss of a book. Updates `principal`.
   */
  recheck(): Promise<void>;
  /** For event streams: fires when the server shuts down (SRV-5) or the caller's session ends (SRV-24). Call it before the work starts. */
  streamSignal(): AbortSignal;
  /** A signal that fires when the server is shutting down (SRV-5). */
  shutdown: AbortSignal;
}

export type Reply =
  | { status: number; json: unknown; headers?: Record<string, string> }
  | { status: number; text: string; headers?: Record<string, string> }
  | { status: 204; headers?: Record<string, string> }
  /** The handler wrote the response itself (SSE). */
  | { streamed: true };

export interface RouteDef {
  method: Method;
  /** Path pattern with `{name}` parameters, as in the OpenAPI description. */
  path: string;
  access: Access;
  operationId: string;
  handler: (ctx: RequestContext) => Promise<Reply> | Reply;
  /** Overrides `server.maxBodyBytes` for this route. */
  maxBodyBytes?: number;
  /** Served before first-run setup is complete (SRV-15). Only health and setup routes set this. */
  beforeSetup?: true;
}

interface Compiled {
  def: RouteDef;
  regex: RegExp;
  names: string[];
}

export class RouteTableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RouteTableError";
  }
}

export class Router {
  private readonly compiled: Compiled[];

  readonly routes: readonly RouteDef[];

  constructor(routes: readonly RouteDef[]) {
    this.routes = routes;
    const seen = new Set<string>();
    this.compiled = routes.map((def) => {
      // Checked at runtime as well as by the type, so a route built dynamically cannot slip through.
      if (!(accessLevels as readonly string[]).includes(def.access as string)) {
        throw new RouteTableError(`route ${def.method} ${def.path} declares no valid access level`);
      }
      if (!def.operationId) throw new RouteTableError(`route ${def.method} ${def.path} has no operationId`);
      const key = `${def.method} ${def.path}`;
      if (seen.has(key)) throw new RouteTableError(`route ${key} is declared twice`);
      seen.add(key);
      const names: string[] = [];
      const pattern = def.path
        .split("/")
        .map((seg) => {
          const m = /^\{([a-zA-Z]+)\}$/.exec(seg);
          if (m) {
            names.push(m[1]!);
            return "([^/]+)";
          }
          return seg.replace(/[.*+?^$()|[\]\\]/g, "\\$&");
        })
        .join("/");
      return { def, regex: new RegExp(`^${pattern}$`), names };
    });
  }

  /** The matching route, or the methods allowed on the path, or nothing. */
  match(
    method: string,
    pathname: string,
  ): { route: RouteDef; params: Record<string, string> } | { allow: string[] } | undefined {
    const allow: string[] = [];
    for (const c of this.compiled) {
      const m = c.regex.exec(pathname);
      if (!m) continue;
      if (c.def.method === method || (method === "HEAD" && c.def.method === "GET")) {
        const params: Record<string, string> = {};
        try {
          c.names.forEach((n, i) => {
            params[n] = decodeURIComponent(m[i + 1]!);
          });
        } catch {
          return undefined; // A malformed escape names nothing.
        }
        return { route: c.def, params };
      }
      allow.push(c.def.method);
    }
    return allow.length > 0 ? { allow } : undefined;
  }
}

/** The one guard (SRV-34): 401 without a principal, 403 when the principal's role may not use the route. */
export function authorize(access: Access, principal: Principal | null): void {
  if (access === "public") return;
  if (!principal) throw problems.authRequired();
  if (access === "worker") {
    if (principal.kind !== "worker") throw problems.forbidden();
    return;
  }
  // Worker tokens never reach user or admin routes (SRV-I8).
  if (principal.kind !== "user") throw problems.forbidden();
  if (access === "admin" && principal.role !== "admin") throw problems.forbidden();
}
