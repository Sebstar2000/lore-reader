// SPDX-License-Identifier: AGPL-3.0-only
// The preflight report (WEB-15, LIB-23): check and correct a converted book before it joins a shelf. One
// form holds every choice; "Save" applies the changes, and "Add to the shelf" applies them and confirms.
// Only fields that changed are sent, so the rest keep their provenance ("from the file").
import { error, fail, redirect } from "@sveltejs/kit";
import { api } from "#lib/server/api.ts";
import { fieldErrors, problemMessage } from "#lib/problem.ts";
import { messages } from "#lib/messages.ts";
import { metadataEdits, text } from "#lib/metadata-form.ts";
import type { ImportRecord, PreflightReport } from "#lib/types.ts";
import type { Actions, PageServerLoad, RequestEvent } from "./$types";

export const load: PageServerLoad = async (event) => {
  const r = await api<ImportRecord>(event, "GET", `/api/v1/imports/${encodeURIComponent(event.params.id)}`);
  if (!r.ok) error(r.status === 404 ? 404 : r.status, problemMessage(r.problem));
  if (r.data.status === "confirmed" && r.data.result) redirect(303, `/books/${r.data.result.bookId}`);
  return { record: r.data, admin: event.locals.user?.role === "admin" };
};

/** The edits the form makes to the report, as the API's PreflightEdits; empty when nothing changed. */
function editsFrom(f: FormData, report: PreflightReport, admin: boolean): Record<string, unknown> {
  const edits: Record<string, unknown> = {};
  const { title, ...metadata } = metadataEdits(f, report.metadata);
  if (title !== undefined) edits["title"] = title;
  if (Object.keys(metadata).length) edits["metadata"] = metadata;

  const cover = text(f, "cover");
  if ((cover === "source" || cover === "generated" || cover === "keep") && cover !== report.cover.chosen)
    edits["cover"] = cover;

  if (admin) {
    const label = text(f, "rightsLabel");
    const rights: Record<string, string> = { label };
    if (text(f, "rightsSource")) rights["source"] = text(f, "rightsSource");
    if (text(f, "rightsNote")) rights["note"] = text(f, "rightsNote");
    if (report.rights.sourceId) rights["sourceId"] = report.rights.sourceId;
    const was = { ...report.rights };
    if (
      (label === "user-supplied" || label === "public-domain") &&
      (label !== was.label ||
        (rights["source"] ?? "") !== (was.source ?? "") ||
        (rights["note"] ?? "") !== (was.note ?? ""))
    )
      edits["rights"] = rights;
  }

  const profileId = text(f, "profileId") || null;
  const policy = text(f, "policy");
  const chosen = report.profile.chosen;
  // The policy select shows the current policy, so an unchanged policy with a new profile means "the new
  // profile's default": a book corrected from an essay collection to fiction must not stay open.
  const policyChanged = policy !== "" && policy !== chosen.policy;
  if (profileId !== chosen.profileId || policyChanged) {
    edits["profile"] = policyChanged ? { profileId, policy } : { profileId };
  }

  const sections: Record<string, Record<string, unknown>> = {};
  for (const s of report.sections) {
    const c: Record<string, unknown> = {};
    const role = text(f, `role:${s.key}`);
    if (role && role !== s.role) c["role"] = role;
    const exclude = f.get(`exclude:${s.key}`) === "on";
    if (exclude !== s.excluded) c["exclude"] = exclude;
    if (s.ordinal > 0) {
      const merge = f.get(`merge:${s.key}`) === "on";
      if (merge !== s.mergeWithPrevious) c["mergeWithPrevious"] = merge;
    }
    if (Object.keys(c).length) sections[s.key] = c;
  }
  if (Object.keys(sections).length) edits["sections"] = sections;
  const splits = f.getAll("split").filter((v): v is string => typeof v === "string");
  const current = report.sections.map((s) => s.splitAt).filter((k): k is string => k !== null);
  if ([...splits].sort().join("\u0000") !== [...current].sort().join("\u0000")) edits["splits"] = splits;
  // Units (LIB-23): keep or reject them, or untick starts to join a unit to the one before.
  if (f.get("unitsShown")) {
    const accept = f.get("unitsAccept") === "on";
    const listed = report.structure.list.map((u) => u.startKey);
    const starts = f.getAll("unitStart").filter((v): v is string => typeof v === "string");
    if (accept !== report.structure.accepted) edits["units"] = { accept };
    else if (accept && listed.length && starts.join("\u0000") !== listed.join("\u0000"))
      edits["units"] = { accept: true, starts };
  }
  return edits;
}

async function save(event: RequestEvent): Promise<{ record: ImportRecord } | ReturnType<typeof fail>> {
  const id = encodeURIComponent(event.params.id);
  const f = await event.request.formData();
  const current = await api<ImportRecord>(event, "GET", `/api/v1/imports/${id}`);
  if (!current.ok || !current.data.report) {
    return fail(409, { message: messages.preflightGone(current.ok ? current.data.status : "gone"), fields: {} });
  }
  const report = current.data.report;
  if (Number(f.get("revision")) !== report.revision) return fail(409, { message: messages.preflightStale, fields: {} });
  const edits = editsFrom(f, report, event.locals.user?.role === "admin");
  if (Object.keys(edits).length === 0) return { record: current.data };
  const r = await api<ImportRecord>(event, "POST", `/api/v1/imports/${id}/preflight`, {
    revision: report.revision,
    edits,
  });
  if (!r.ok) {
    // Field paths look like edits.metadata.editionDate: the form's field is the last part.
    const fields: Record<string, string> = {};
    for (const [path, msg] of Object.entries(fieldErrors(r.problem))) fields[path.split(".").pop()!] ??= msg;
    const message = r.problem.code === "import.stale-revision" ? messages.preflightStale : problemMessage(r.problem);
    return fail(r.status, { message, fields });
  }
  return { record: r.data };
}

export const actions: Actions = {
  save: async (event) => {
    const r = await save(event);
    if ("record" in r) return { saved: true };
    return r;
  },
  confirm: async (event) => {
    const r = await save(event);
    if (!("record" in r)) return r;
    const id = encodeURIComponent(event.params.id);
    const done = await api<ImportRecord>(event, "POST", `/api/v1/imports/${id}/confirm`, {
      revision: r.record.report!.revision,
    });
    if (!done.ok) return fail(done.status, { message: problemMessage(done.problem), fields: {} });
    redirect(303, `/books/${done.data.result!.bookId}`);
  },
  cancel: async (event) => {
    const r = await api(event, "POST", `/api/v1/imports/${encodeURIComponent(event.params.id)}/cancel`);
    if (!r.ok) return fail(r.status, { message: problemMessage(r.problem), fields: {} });
    redirect(303, "/add");
  },
};
