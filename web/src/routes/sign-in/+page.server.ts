// SPDX-License-Identifier: AGPL-3.0-only
// Password sign-in (WEB-10). Passkeys join at M28 and OIDC after Release 1 (server-and-admin milestones).
// The failure message is the same whether or not the account exists (SRV-21).
import { redirect } from "@sveltejs/kit";
import { api } from "#lib/server/api.ts";
import { failWith, keep, readForm, safeNext } from "#lib/server/forms.ts";
import type { Actions, PageServerLoad } from "./$types";

export const load: PageServerLoad = ({ locals, url }) => {
  if (locals.user) redirect(303, safeNext(url.searchParams.get("next")));
};

export const actions: Actions = {
  default: async (event) => {
    const f = await readForm(event.request, ["identifier", "password"]);
    const r = await api(event, "POST", "/api/v1/auth/sign-in", {
      identifier: f["identifier"],
      password: f["password"],
    });
    if (!r.ok) return failWith(r.problem, keep(f, ["identifier"]));
    redirect(303, safeNext(event.url.searchParams.get("next")));
  },
};
