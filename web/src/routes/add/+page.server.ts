// SPDX-License-Identifier: AGPL-3.0-only
// Adding books (WEB-15). With scripts on, the page uploads each file straight to the import API with
// progress; this action is the fallback before scripts load: it forwards the posted files to the same API
// (within the page request size limit) and opens the preflight report.
import { redirect } from "@sveltejs/kit";
import { apiRaw } from "#lib/server/api.ts";
import { problemMessage } from "#lib/problem.ts";
import { messages } from "#lib/messages.ts";
import { api } from "#lib/server/api.ts";
import type { EnabledImporter, ImportRecord } from "#lib/types.ts";
import type { Actions, PageServerLoad } from "./$types";

export interface UploadOutcome {
  fileName: string;
  importId: string | null;
  message: string | null;
  duplicateOf: string | null;
}

/** Public-domain sources an admin has enabled (WEB-17), offered beside the file upload. */
export const load: PageServerLoad = async (event) => {
  const r = await api<{ items: EnabledImporter[] }>(event, "GET", "/api/v1/importers");
  return { sources: r.ok ? r.data.items : [] };
};

export const actions: Actions = {
  default: async (event) => {
    const data = await event.request.formData();
    const visibility = data.get("visibility") === "private" ? "private" : "library";
    const allowDuplicate = data.get("allowDuplicate") === "on";
    const files = data.getAll("files").filter((f): f is File => f instanceof File && f.size > 0);
    if (files.length === 0) return { outcomes: [] as UploadOutcome[], message: messages.addNoFile, visibility };
    const outcomes: UploadOutcome[] = [];
    for (const file of files) {
      const q = new URLSearchParams({ fileName: file.name, visibility });
      if (allowDuplicate) q.set("allowDuplicate", "true");
      const r = await apiRaw<ImportRecord>(
        event,
        "POST",
        `/api/v1/imports?${q}`,
        new Uint8Array(await file.arrayBuffer()),
        "application/octet-stream",
      );
      if (r.ok) outcomes.push({ fileName: file.name, importId: r.data.id, message: null, duplicateOf: null });
      else
        outcomes.push({
          fileName: file.name,
          importId: null,
          message: r.problem.code === "import.library-admins-only" ? messages.addAdminsOnly : problemMessage(r.problem),
          duplicateOf: r.problem.code === "import.duplicate" ? (r.problem.bookId ?? null) : null,
        });
    }
    if (outcomes.length === 1 && outcomes[0]!.importId) redirect(303, `/imports/${outcomes[0]!.importId}`);
    return { outcomes, message: null, visibility };
  },
};
