// SPDX-License-Identifier: AGPL-3.0-only
// Public-domain sources (SRV-45, LIB-53, LIB-54, LIB-26): turn each source on or off, download its catalogue
// on demand, and allow confident importer jobs to skip the review step.
import { error, fail } from "@sveltejs/kit";
import { api } from "#lib/server/api.ts";
import { problemMessage } from "#lib/problem.ts";
import type { ImporterSource } from "#lib/types.ts";
import type { Actions, PageServerLoad } from "./$types";

export const load: PageServerLoad = async (event) => {
  const r = await api<{ autoConfirm: boolean; items: ImporterSource[] }>(event, "GET", "/api/v1/admin/importers");
  if (!r.ok) error(r.status, problemMessage(r.problem));
  return { autoConfirm: r.data.autoConfirm, sources: r.data.items };
};

const sourceId = (v: FormDataEntryValue | null): string | null =>
  typeof v === "string" && /^[a-z0-9-]+$/.test(v) ? v : null;

export const actions: Actions = {
  save: async (event) => {
    const f = await event.request.formData();
    const listed = await api<{ items: ImporterSource[] }>(event, "GET", "/api/v1/admin/importers");
    if (!listed.ok) return fail(listed.status, { message: problemMessage(listed.problem) });
    for (const s of listed.data.items) {
      const enabled = f.get(`enabled-${s.id}`) === "on";
      if (enabled === s.enabled) continue;
      const r = await api(event, "PUT", `/api/v1/admin/importers/${s.id}`, { enabled });
      if (!r.ok) return fail(r.status, { message: problemMessage(r.problem) });
    }
    const r = await api(event, "PUT", "/api/v1/admin/importers", { autoConfirm: f.get("autoConfirm") === "on" });
    if (!r.ok) return fail(r.status, { message: problemMessage(r.problem) });
    return { saved: true };
  },
  refresh: async (event) => {
    const id = sourceId((await event.request.formData()).get("id"));
    if (!id) return fail(400, { message: "" });
    const r = await api(event, "POST", `/api/v1/admin/importers/${id}/refresh`);
    if (!r.ok) return fail(r.status, { message: problemMessage(r.problem) });
    return { refreshing: id };
  },
};
