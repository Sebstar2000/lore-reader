// SPDX-License-Identifier: AGPL-3.0-only
// A reset link from an admin (SRV-26): choose a new password, end every other session, and be signed in.
import { redirect } from "@sveltejs/kit";
import { api } from "#lib/server/api.ts";
import { failWith, readForm } from "#lib/server/forms.ts";
import type { LinkInfo } from "../invite/+page.server.ts";
import type { Actions, PageServerLoad } from "./$types";

export const load: PageServerLoad = async (event) => {
  const token = event.url.searchParams.get("token") ?? "";
  if (!token) return { token, link: null, state: "invalid" as const };
  const r = await api<LinkInfo>(event, "POST", "/api/v1/auth/links/inspect", { token, kind: "reset" });
  if (!r.ok) return { token, link: null, state: "invalid" as const };
  return { token, link: r.data, state: r.data.status };
};

export const actions: Actions = {
  default: async (event) => {
    const f = await readForm(event.request, ["token", "password"]);
    const r = await api(event, "POST", "/api/v1/auth/reset", { token: f["token"], password: f["password"] });
    if (!r.ok) return failWith(r.problem, {});
    redirect(303, "/");
  },
};
