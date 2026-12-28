// SPDX-License-Identifier: AGPL-3.0-only
// Your account (part of WEB-40): change the password, and see and end the sessions signed in to it (SRV-24).
import { redirect } from "@sveltejs/kit";
import { api } from "#lib/server/api.ts";
import { failWith, readForm } from "#lib/server/forms.ts";
import type { Page } from "#lib/types.ts";
import type { Actions, PageServerLoad } from "./$types";

export interface SessionView {
  id: string;
  kind: "cookie" | "device";
  deviceName: string | null;
  createdAt: string;
  lastSeenAt: string;
  current: boolean;
}

export const load: PageServerLoad = async (event) => {
  const r = await api<Page<SessionView>>(event, "GET", "/api/v1/me/sessions");
  return { sessions: r.ok ? r.data.items : [], done: event.url.searchParams.get("done") };
};

// Each action ends in a redirect: a password change replaces this session, so the page has to load again
// with the new cookie.
export const actions: Actions = {
  password: async (event) => {
    const f = await readForm(event.request, ["currentPassword", "newPassword", "keepOthers"]);
    const r = await api(event, "PUT", "/api/v1/me/password", {
      currentPassword: f["currentPassword"],
      newPassword: f["newPassword"],
      revokeOtherSessions: f["keepOthers"] !== "on",
    });
    if (!r.ok) return failWith(r.problem, {});
    redirect(303, "/account?done=password");
  },
  end: async (event) => {
    const { id } = await readForm(event.request, ["id"]);
    const r = await api(event, "DELETE", `/api/v1/me/sessions/${encodeURIComponent(id!)}`);
    if (!r.ok) return failWith(r.problem, {});
    redirect(303, "/account?done=ended");
  },
  endOthers: async (event) => {
    const r = await api(event, "POST", "/api/v1/me/sessions/revoke-others");
    if (!r.ok) return failWith(r.problem, {});
    redirect(303, "/account?done=ended");
  },
};
