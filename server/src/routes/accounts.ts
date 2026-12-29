// SPDX-License-Identifier: AGPL-3.0-only
// Setup, sign-in, account and user-administration routes (SRV-15 to SRV-18, SRV-20 to SRV-24, SRV-26).
// Handlers take the user only from the session (SRV-36, P1); ids in bodies never pick whose data is used.
import type { Accounts, InviteView } from "../accounts/service.ts";
import type { Budgets } from "../ai/budget.ts";
import { getUser, userView, type UserRow } from "../accounts/users.ts";
import type { Config } from "../config/load.ts";
import { derive } from "../config/validate.ts";
import { pageOf, parsePageRequest } from "../http/pagination.ts";
import { ProblemError, problems } from "../http/problem.ts";
import type { Principal, Reply, RequestContext, RouteDef } from "../http/router.ts";

export interface AccountDeps {
  accounts: Accounts;
  config: Config;
  /** Boot validation results, shown during setup (SRV-16). */
  warnings: string[];
  /** The instance AI budget, confirmed during setup (AI-23). */
  budgets?: Budgets;
}

type UserPrincipal = Extract<Principal, { kind: "user" }>;

/** The signed-in user. Every `user` and `admin` route has one: the guard ran before the handler. */
export function me(ctx: RequestContext): UserPrincipal {
  const p = ctx.principal;
  if (p?.kind !== "user") throw problems.authRequired();
  return p;
}

async function object(ctx: RequestContext): Promise<Record<string, unknown>> {
  const body = await ctx.body();
  if (body === undefined) return {};
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    throw problems.validation([], "The body must be a JSON object.");
  }
  return body as Record<string, unknown>;
}

export function accountRoutes(d: AccountDeps): RouteDef[] {
  const { accounts } = d;
  const aiBudget = (): { aiBudget?: { limit: number; currency: string; period: "month" } } => {
    const b = d.budgets?.instance();
    return b ? { aiBudget: { limit: b.limit, currency: b.currency, period: "month" } } : {};
  };
  const origin = derive(d.config).publicOrigin;
  const signedIn = (status: number, r: { user: UserRow; token: string }): Reply => ({
    status,
    json: { user: userView(r.user) },
    headers: { "set-cookie": accounts.sessions.setCookie(r.token) },
  });
  const linkView = (r: { invite: InviteView; token: string }, page: "invite" | "reset"): unknown => ({
    ...r.invite,
    token: r.token,
    url: `${origin}/${page}?token=${r.token}`,
  });

  return [
    // First-run setup (SRV-15, SRV-16).
    {
      method: "GET",
      path: "/api/v1/setup",
      access: "public",
      operationId: "getSetupState",
      beforeSetup: true,
      handler: () => ({
        status: 200,
        json: accounts.setupComplete()
          ? { setupRequired: false, checks: [], publicUrl: d.config.publicUrl }
          : { setupRequired: true, checks: d.warnings, publicUrl: d.config.publicUrl, ...aiBudget() },
      }),
    },
    {
      method: "POST",
      path: "/api/v1/setup",
      access: "public",
      operationId: "completeSetup",
      beforeSetup: true,
      handler: async (ctx) => {
        const body = await object(ctx);
        // The monthly AI spending limit the admin confirms at setup (AI-23); the default stands without one.
        const limit = body["aiMonthlyBudget"];
        if (limit !== undefined && (typeof limit !== "number" || !(limit >= 0) || limit > 1_000_000)) {
          throw problems.validation([{ path: "aiMonthlyBudget", code: "invalid" }]);
        }
        const done = await accounts.completeSetup(body, ctx.clientAddress);
        if (typeof limit === "number") d.budgets?.setInstance({ limit });
        return signedIn(201, done);
      },
    },

    // Sign-in and sign-out (SRV-20 to SRV-23).
    {
      method: "POST",
      path: "/api/v1/auth/sign-in",
      access: "public",
      operationId: "signInPassword",
      handler: async (ctx) => {
        const b = await object(ctx);
        return signedIn(200, await accounts.signIn(b["identifier"], b["password"], ctx.clientAddress));
      },
    },
    {
      method: "POST",
      path: "/api/v1/auth/sign-out",
      access: "user",
      operationId: "signOut",
      handler: (ctx) => {
        const p = me(ctx);
        if (p.sessionId) accounts.sessions.revoke(p.userId, p.sessionId);
        // Covers and book images are cached for the account that is leaving (P7).
        return {
          status: 204,
          headers: { "set-cookie": accounts.sessions.clearCookie(), "clear-site-data": '"cache"' },
        };
      },
    },
    {
      method: "POST",
      path: "/api/v1/auth/invites/accept",
      access: "public",
      operationId: "acceptInvite",
      handler: async (ctx) => signedIn(201, await accounts.acceptInvite(await object(ctx))),
    },
    {
      // What an invite or reset link grants, before it is used (WEB-11). Only the link's holder can ask:
      // the token is the key. The token travels in the body so it stays out of URLs and logs.
      method: "POST",
      path: "/api/v1/auth/links/inspect",
      access: "public",
      operationId: "inspectLink",
      handler: async (ctx) => {
        const b = await object(ctx);
        return { status: 200, json: accounts.inspectLink(b["token"], b["kind"]) };
      },
    },
    {
      method: "POST",
      path: "/api/v1/auth/reset",
      access: "public",
      operationId: "acceptReset",
      handler: async (ctx) => signedIn(200, await accounts.acceptReset(await object(ctx))),
    },

    // The signed-in user's account (SRV-24).
    {
      method: "GET",
      path: "/api/v1/me",
      access: "user",
      operationId: "getMe",
      handler: (ctx) => ({ status: 200, json: userView(getUser(accounts.db, me(ctx).userId)!) }),
    },
    {
      method: "PATCH",
      path: "/api/v1/me",
      access: "user",
      operationId: "updateMe",
      handler: async (ctx) => ({ status: 200, json: userView(accounts.updateMe(me(ctx).userId, await object(ctx))) }),
    },
    {
      method: "PUT",
      path: "/api/v1/me/password",
      access: "user",
      operationId: "changePassword",
      handler: async (ctx) => {
        const p = me(ctx);
        const { token, ...done } = await accounts.changePassword(p.userId, p.sessionId, await object(ctx));
        return {
          status: 200,
          json: done,
          ...(token !== undefined ? { headers: { "set-cookie": accounts.sessions.setCookie(token) } } : {}),
        };
      },
    },
    {
      method: "GET",
      path: "/api/v1/me/sessions",
      access: "user",
      operationId: "listSessions",
      handler: (ctx) => {
        const p = me(ctx);
        return { status: 200, json: { items: accounts.sessions.list(p.userId, p.sessionId), nextCursor: null } };
      },
    },
    {
      method: "DELETE",
      path: "/api/v1/me/sessions/{sessionId}",
      access: "user",
      operationId: "revokeSession",
      handler: (ctx) => {
        if (!accounts.sessions.revoke(me(ctx).userId, ctx.params["sessionId"]!)) {
          throw new ProblemError(404, "session.not-found", "Session not found");
        }
        return { status: 204 };
      },
    },
    {
      method: "POST",
      path: "/api/v1/me/sessions/revoke-others",
      access: "user",
      operationId: "revokeOtherSessions",
      handler: (ctx) => {
        const p = me(ctx);
        return { status: 200, json: { revokedSessions: accounts.sessions.revokeAll(p.userId, p.sessionId) } };
      },
    },

    // User administration (SRV-18, SRV-24, SRV-26, SRV-33). Admins manage, never read (SRV-39): these
    // views hold account fields only.
    {
      method: "GET",
      path: "/api/v1/admin/users",
      access: "admin",
      operationId: "listUsers",
      handler: (ctx) => {
        const req = parsePageRequest(ctx.url.searchParams, (v): v is string => typeof v === "string");
        const all = (accounts.db.prepare(`SELECT * FROM users ORDER BY id DESC`).all() as unknown as UserRow[]).map(
          userView,
        );
        const page = pageOf(all, req, (u) => u.id);
        return { status: 200, json: page };
      },
    },
    {
      method: "PUT",
      path: "/api/v1/admin/users/{userId}/role",
      access: "admin",
      operationId: "setRole",
      handler: async (ctx) => {
        const r = accounts.setRole(ctx.params["userId"]!, (await object(ctx))["role"]);
        accounts.audit(me(ctx).userId, "user.role", [r.after.id], { role: r.before }, { role: r.after.role });
        return { status: 200, json: userView(r.after) };
      },
    },
    {
      method: "PUT",
      path: "/api/v1/admin/users/{userId}/status",
      access: "admin",
      operationId: "setStatus",
      handler: async (ctx) => {
        const r = accounts.setStatus(ctx.params["userId"]!, (await object(ctx))["status"]);
        accounts.audit(me(ctx).userId, "user.status", [r.after.id], { status: r.before }, { status: r.after.status });
        return { status: 200, json: userView(r.after) };
      },
    },
    {
      method: "POST",
      path: "/api/v1/admin/users/{userId}/reset-links",
      access: "admin",
      operationId: "issueResetLink",
      handler: (ctx) => {
        const r = accounts.issueResetLink(me(ctx).userId, ctx.params["userId"]!);
        accounts.audit(me(ctx).userId, "reset.issue", [r.invite.id, ctx.params["userId"]!]);
        return { status: 201, json: linkView(r, "reset") };
      },
    },
    {
      method: "GET",
      path: "/api/v1/admin/invites",
      access: "admin",
      operationId: "listInvites",
      handler: (ctx) => {
        const req = parsePageRequest(ctx.url.searchParams, (v): v is string => typeof v === "string");
        return { status: 200, json: pageOf(accounts.listInvites(), req, (i) => i.id) };
      },
    },
    {
      method: "POST",
      path: "/api/v1/admin/invites",
      access: "admin",
      operationId: "createInvite",
      handler: async (ctx) => {
        const b = await object(ctx);
        const r = accounts.createInvite(me(ctx).userId, b["role"], b["expiresInDays"]);
        accounts.audit(me(ctx).userId, "invite.create", [r.invite.id], undefined, { role: r.invite.role });
        return { status: 201, json: linkView(r, "invite") };
      },
    },
    {
      method: "DELETE",
      path: "/api/v1/admin/invites/{inviteId}",
      access: "admin",
      operationId: "revokeInvite",
      handler: (ctx) => {
        const invite = accounts.revokeInvite(ctx.params["inviteId"]!);
        accounts.audit(me(ctx).userId, "invite.revoke", [invite.id]);
        return { status: 200, json: invite };
      },
    },
  ];
}
