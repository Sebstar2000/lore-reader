// SPDX-License-Identifier: AGPL-3.0-only
// First-run setup (WEB-9, SRV-15, SRV-16): confirm the instance address, see the configuration checks and
// create the first admin with a password, confirm the monthly AI spending limit (AI-23), and add the
// public-domain sample book (M05) unless unticked. Optionally it turns on the Project Gutenberg importer and
// downloads its catalogue (M20). Passkeys (M28) join this page with the milestone that builds them; provider
// bindings are set in the admin API until the admin pages (M28).
import { redirect } from "@sveltejs/kit";
import { api, cookiesSetSoFar } from "#lib/server/api.ts";
import { failWith, keep, optional, readForm } from "#lib/server/forms.ts";
import type { Actions, PageServerLoad } from "./$types";

interface SetupState {
  setupRequired: boolean;
  checks: string[];
  publicUrl: string;
  aiBudget?: { limit: number; currency: string; period: "month" };
}

const kept = ["username", "displayName", "email", "aiMonthlyBudget"];
const sampleBook = "stevenson-jekyll-hyde";

export const load: PageServerLoad = async (event) => {
  const r = await api<SetupState>(event, "GET", "/api/v1/setup");
  if (r.ok && !r.data.setupRequired) redirect(303, event.locals.user ? "/" : "/sign-in");
  const state = r.ok ? r.data : { setupRequired: true, checks: [], publicUrl: "" };
  const configured = state.publicUrl ? new URL(state.publicUrl).host : "";
  const used = event.request.headers.get("host") ?? "";
  return {
    checks: state.checks,
    publicUrl: state.publicUrl,
    addressMismatch: configured !== "" && used !== "" && configured !== used ? used : null,
    token: event.url.searchParams.get("token") ?? "",
    aiBudget: state.aiBudget ?? null,
  };
};

export const actions: Actions = {
  default: async (event) => {
    const f = await readForm(event.request, ["setupToken", ...kept, "password", "sample", "importers"]);
    const budget = optional(f["aiMonthlyBudget"]);
    const r = await api(event, "POST", "/api/v1/setup", {
      setupToken: f["setupToken"],
      username: f["username"],
      displayName: optional(f["displayName"]),
      email: optional(f["email"]),
      password: f["password"],
      // Sent as typed; the server says if it is not a number (AI-23).
      ...(budget !== undefined ? { aiMonthlyBudget: Number.isNaN(Number(budget)) ? budget : Number(budget) } : {}),
    });
    if (!r.ok) {
      if (r.problem.code === "setup.complete") redirect(303, "/sign-in");
      // The token goes back too: it is the reader's own entry for this attempt.
      const failure = failWith(r.problem, keep(f, ["setupToken", ...kept]));
      if (r.problem.code === "setup.invalid-token") failure.data.fields["setupToken"] = failure.data.message;
      return failure;
    }
    // The sample book is a convenience: setup has succeeded whether or not it arrives.
    if (f["sample"] === "on") {
      await api(event, "POST", "/api/v1/admin/sample-books", { id: sampleBook }, cookiesSetSoFar(event)).catch(
        () => null,
      );
    }
    // So is turning on the public-domain importer (off unless ticked, LIB-53) and fetching its catalogue.
    if (f["importers"] === "on") {
      const as = cookiesSetSoFar(event);
      const on = await api(event, "PUT", "/api/v1/admin/importers/gutenberg", { enabled: true }, as).catch(() => null);
      if (on?.ok)
        await api(event, "POST", "/api/v1/admin/importers/gutenberg/refresh", undefined, as).catch(() => null);
    }
    redirect(303, "/");
  },
};
