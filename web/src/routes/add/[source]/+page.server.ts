// SPDX-License-Identifier: AGPL-3.0-only
// Adding a public-domain book from an enabled source (WEB-17): search the source's cached catalogue, then
// start a fetch, which becomes an ordinary import with the same preflight review.
import { error, fail, redirect } from "@sveltejs/kit";
import { api } from "#lib/server/api.ts";
import { messages } from "#lib/messages.ts";
import { problemMessage } from "#lib/problem.ts";
import type { CatalogEntry, EnabledImporter, ImporterJob, Page } from "#lib/types.ts";
import type { Actions, PageServerLoad } from "./$types";

export const load: PageServerLoad = async (event) => {
  const source = event.params.source;
  const list = await api<{ items: EnabledImporter[] }>(event, "GET", "/api/v1/importers");
  const info = list.ok ? list.data.items.find((s) => s.id === source) : undefined;
  if (!info) error(404, messages.notFound);
  const q = (event.url.searchParams.get("q") ?? "").slice(0, 200);
  const cursor = event.url.searchParams.get("cursor") ?? "";
  const params = new URLSearchParams({ q, limit: "20" });
  if (cursor) params.set("cursor", cursor);
  const r = await api<Page<CatalogEntry> & { total: number }>(
    event,
    "GET",
    `/api/v1/importers/${encodeURIComponent(source)}/catalog?${params}`,
  );
  return {
    source: info,
    q,
    results: r.ok ? r.data : null,
    unavailable: !r.ok
      ? r.problem.code === "importer.no-catalogue"
        ? messages.sourceNoCatalog
        : problemMessage(r.problem)
      : null,
  };
};

export const actions: Actions = {
  default: async (event) => {
    const f = await event.request.formData();
    const sourceBookId = f.get("sourceBookId");
    const visibility = f.get("visibility") === "private" ? "private" : "library";
    if (typeof sourceBookId !== "string" || !/^[A-Za-z0-9._-]{1,40}$/.test(sourceBookId))
      return fail(400, { message: messages.sourceNoMatch });
    const r = await api<ImporterJob>(
      event,
      "POST",
      `/api/v1/importers/${encodeURIComponent(event.params.source)}/jobs`,
      { sourceBookId, visibility },
    );
    if (!r.ok)
      return fail(r.status, {
        message: r.problem.code === "import.library-admins-only" ? messages.addAdminsOnly : problemMessage(r.problem),
      });
    redirect(303, `/add/${encodeURIComponent(event.params.source)}/jobs/${r.data.id}`);
  },
};
