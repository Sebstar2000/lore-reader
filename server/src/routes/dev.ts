// SPDX-License-Identifier: AGPL-3.0-only
// The dev-agent sign-in (SRV-28): lets an agent or a developer test a local instance without real
// credentials. The route exists only when `dev.agentLogin` is set, and then refuses, with the reason,
// unless every condition holds: not production mode, a loopback public URL, a request from a loopback
// address with a loopback Origin, and a token of at least 32 characters compared in constant time.
import { isIP } from "node:net";
import { findByIdentifier, userView } from "../accounts/users.ts";
import type { Sessions } from "../auth/sessions.ts";
import { sameSecret } from "../auth/tokens.ts";
import type { Config } from "../config/load.ts";
import { isLoopbackHost } from "../config/validate.ts";
import type { DatabaseSync } from "node:sqlite";
import { ProblemError } from "../http/problem.ts";
import type { RouteDef } from "../http/router.ts";

export const minDevTokenLength = 32;

/** Why the dev-agent sign-in is refused for this config, or undefined when config allows it. */
export function devLoginConfigProblem(config: Config): string | undefined {
  if (!config.dev.agentLogin) return "dev.agentLogin is not set";
  if (config.production) return "the server runs in production mode";
  if (!isLoopbackHost(new URL(config.publicUrl).hostname)) return "the public URL is not a loopback address";
  if ((config.dev.agentToken ?? "").length < minDevTokenLength) {
    return `dev.agentToken must be at least ${minDevTokenLength} characters`;
  }
  return undefined;
}

const refused = (reason: string): ProblemError =>
  new ProblemError(403, "dev.login-refused", "Dev-agent sign-in refused", reason);

function loopbackAddress(a: string | undefined): boolean {
  if (!a) return false;
  const v = a.replace(/^::ffff:/, "");
  return isIP(v) !== 0 && isLoopbackHost(v);
}

export function devRoutes(d: { config: Config; db: DatabaseSync; sessions: Sessions }): RouteDef[] {
  if (!d.config.dev.agentLogin) return [];
  return [
    {
      method: "POST",
      path: "/api/v1/dev/sign-in",
      access: "public",
      operationId: "devSignIn",
      handler: async (ctx) => {
        const problem = devLoginConfigProblem(d.config);
        if (problem) throw refused(problem);
        // The socket's own address: forwarded headers do not count here.
        if (!loopbackAddress(ctx.req.socket.remoteAddress)) throw refused("the request is not from a loopback address");
        const origin = ctx.req.headers.origin;
        if (typeof origin !== "string" || !URL.canParse(origin) || !isLoopbackHost(new URL(origin).hostname)) {
          throw refused("the request has no loopback Origin");
        }
        const body = (await ctx.body()) as { token?: unknown; username?: unknown } | undefined;
        if (typeof body?.token !== "string" || !sameSecret(body.token, d.config.dev.agentToken!)) {
          throw refused("the token is not right");
        }
        const user = typeof body.username === "string" ? findByIdentifier(d.db, body.username) : undefined;
        if (!user || user.status !== "active") throw refused("no active user has that username");
        const { token } = d.sessions.create(user.id, "cookie", "dev agent");
        return { status: 200, json: { user: userView(user) }, headers: { "set-cookie": d.sessions.setCookie(token) } };
      },
    },
  ];
}
