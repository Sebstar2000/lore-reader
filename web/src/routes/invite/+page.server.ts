// SPDX-License-Identifier: AGPL-3.0-only
// Invite acceptance (WEB-11): shows the instance and the role granted, lets the invitee choose a display
// name and a sign-in method (a password until passkeys join at M28), and explains used or expired links.
import { redirect } from "@sveltejs/kit";
import { api } from "#lib/server/api.ts";
import { failWith, keep, optional, readForm } from "#lib/server/forms.ts";
import type { Actions, PageServerLoad } from "./$types";

export interface LinkInfo {
  kind: "invite" | "reset";
  status: "pending" | "used" | "revoked" | "expired";
  role: "admin" | "member" | "supervised" | null;
  expiresAt: string;
  username: string | null;
}

const kept = ["username", "displayName", "email"];

export const load: PageServerLoad = async (event) => {
  const token = event.url.searchParams.get("token") ?? "";
  if (!token) return { token, link: null, state: "missing" as const };
  const r = await api<LinkInfo>(event, "POST", "/api/v1/auth/links/inspect", { token, kind: "invite" });
  if (!r.ok) return { token, link: null, state: "invalid" as const };
  return { token, link: r.data, state: r.data.status };
};

export const actions: Actions = {
  default: async (event) => {
    const f = await readForm(event.request, ["token", ...kept, "password"]);
    const r = await api(event, "POST", "/api/v1/auth/invites/accept", {
      token: f["token"],
      username: f["username"],
      displayName: optional(f["displayName"]),
      email: optional(f["email"]),
      password: f["password"],
    });
    if (!r.ok) return failWith(r.problem, keep(f, kept));
    redirect(303, "/");
  },
};
