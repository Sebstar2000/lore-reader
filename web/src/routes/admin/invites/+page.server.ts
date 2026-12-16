// SPDX-License-Identifier: AGPL-3.0-only
// Invite a reader (part of WEB-43, brought forward to M05): create an invite link with a role and an
// expiry, copy it, and revoke it. The link is shown once; the server keeps only its hash (SRV-18).
import { fail } from "@sveltejs/kit";
import { api } from "#lib/server/api.ts";
import { problemMessage } from "#lib/problem.ts";
import type { Page } from "#lib/types.ts";
import type { Actions, PageServerLoad } from "./$types";

export interface InviteView {
  id: string;
  kind: "invite" | "reset";
  role: "admin" | "member" | "supervised" | null;
  createdAt: string;
  expiresAt: string;
  status: "pending" | "used" | "revoked" | "expired";
}

export const load: PageServerLoad = async (event) => {
  const r = await api<Page<InviteView>>(event, "GET", "/api/v1/admin/invites?limit=200");
  return { invites: r.ok ? r.data.items.filter((i) => i.kind === "invite") : [] };
};

export const actions: Actions = {
  create: async (event) => {
    const f = await event.request.formData();
    const role = f.get("role") === "admin" ? "admin" : "member";
    const days = Number(f.get("days"));
    const r = await api<InviteView & { url: string }>(event, "POST", "/api/v1/admin/invites", {
      role,
      expiresInDays: Number.isInteger(days) ? days : 7,
    });
    if (!r.ok) return fail(r.status, { message: problemMessage(r.problem) });
    return { created: { url: r.data.url, role: r.data.role, expiresAt: r.data.expiresAt } };
  },
  revoke: async (event) => {
    const id = (await event.request.formData()).get("id");
    if (typeof id !== "string" || !/^[A-Za-z0-9-]+$/.test(id)) return fail(400, { message: "" });
    const r = await api(event, "DELETE", `/api/v1/admin/invites/${id}`);
    if (!r.ok) return fail(r.status, { message: problemMessage(r.problem) });
    return { revoked: id };
  },
};
