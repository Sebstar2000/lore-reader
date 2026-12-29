// SPDX-License-Identifier: AGPL-3.0-only
// Users (part of WEB-43): list accounts, change a role, disable or enable one, and make a password reset
// link. The link is shown once; the server keeps only its hash (SRV-26).
import { fail } from "@sveltejs/kit";
import { api } from "#lib/server/api.ts";
import { problemMessage } from "#lib/problem.ts";
import { readForm } from "#lib/server/forms.ts";
import type { Page } from "#lib/types.ts";
import type { Actions, PageServerLoad } from "./$types";

export interface AdminUser {
  id: string;
  username: string;
  displayName: string;
  role: "admin" | "member" | "supervised";
  status: "active" | "disabled";
  lastSeenAt: string | null;
}

export const load: PageServerLoad = async (event) => {
  const users: AdminUser[] = [];
  let cursor: string | null = "";
  while (cursor !== null) {
    const after: string = cursor ? `&cursor=${encodeURIComponent(cursor)}` : "";
    const r = await api<Page<AdminUser>>(event, "GET", `/api/v1/admin/users?limit=200${after}`);
    if (!r.ok) break;
    users.push(...r.data.items);
    cursor = r.data.nextCursor;
  }
  return { users: users.sort((a, b) => a.username.localeCompare(b.username)) };
};

export const actions: Actions = {
  role: async (event) => {
    const f = await readForm(event.request, ["id", "role"]);
    const r = await api<AdminUser>(event, "PUT", `/api/v1/admin/users/${encodeURIComponent(f["id"]!)}/role`, {
      role: f["role"],
    });
    if (!r.ok) return fail(r.status, { message: problemMessage(r.problem) });
    return { changed: r.data };
  },
  status: async (event) => {
    const f = await readForm(event.request, ["id", "status"]);
    const r = await api<AdminUser>(event, "PUT", `/api/v1/admin/users/${encodeURIComponent(f["id"]!)}/status`, {
      status: f["status"],
    });
    if (!r.ok) return fail(r.status, { message: problemMessage(r.problem) });
    return { changed: r.data };
  },
  reset: async (event) => {
    const f = await readForm(event.request, ["id", "username"]);
    const path = `/api/v1/admin/users/${encodeURIComponent(f["id"]!)}/reset-links`;
    const r = await api<{ url: string; expiresAt: string }>(event, "POST", path);
    if (!r.ok) return fail(r.status, { message: problemMessage(r.problem) });
    return { link: { url: r.data.url, expiresAt: r.data.expiresAt, username: f["username"]! } };
  },
};
