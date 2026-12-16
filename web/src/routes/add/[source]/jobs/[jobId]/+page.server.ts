// SPDX-License-Identifier: AGPL-3.0-only
// An importer job (WEB-17): while the book is being fetched the page refreshes itself; once the file is in,
// it goes to the import's preflight review (or the book, if it confirmed itself, LIB-26).
import { error, redirect } from "@sveltejs/kit";
import { api } from "#lib/server/api.ts";
import { problemMessage } from "#lib/problem.ts";
import type { EnabledImporter, ImportRecord, ImporterJob } from "#lib/types.ts";
import type { PageServerLoad } from "./$types";

export const load: PageServerLoad = async (event) => {
  const r = await api<ImporterJob>(event, "GET", `/api/v1/importer-jobs/${encodeURIComponent(event.params.jobId)}`);
  if (!r.ok) error(r.status, problemMessage(r.problem));
  const job = r.data;
  if (job.status === "imported" && job.importId) {
    const rec = await api<ImportRecord>(event, "GET", `/api/v1/imports/${job.importId}`);
    if (rec.ok && rec.data.status === "confirmed" && rec.data.result) redirect(303, `/books/${rec.data.result.bookId}`);
    redirect(303, `/imports/${job.importId}`);
  }
  const list = await api<{ items: EnabledImporter[] }>(event, "GET", "/api/v1/importers");
  const name = (list.ok ? list.data.items.find((s) => s.id === job.source)?.displayName : undefined) ?? job.source;
  return { job, sourceName: name };
};
