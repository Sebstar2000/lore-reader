// SPDX-License-Identifier: AGPL-3.0-only
// AI jobs and approvals (WEB-47 in part, brought forward from M28 as M28a): runs waiting for approval with
// their cost estimate (ING-12, ING-14), approval with an optional spending cap, cancel, what is running, and
// recent runs with actual against estimate (ING-15). Retry and connected workers arrive with the rest of
// WEB-47 at M28.
//
// Every approval names the preview revision the admin saw: the server's own list of where the run's text
// may go (each role's model and fallbacks) with the estimate. If any of it changed, the server refuses the
// approval, and the run then sends text only to the targets approved (ING-12, D27). Approving several
// search jobs at once approves exactly the jobs shown, each at its shown revision.
import { error, fail } from "@sveltejs/kit";
import { api } from "#lib/server/api.ts";
import { messages } from "#lib/messages.ts";
import { problemMessage } from "#lib/problem.ts";
import type { ApprovalPreview, Book, IngestionJob } from "#lib/types.ts";
import type { Actions, PageServerLoad } from "./$types";

type Jobs = { items: IngestionJob[] };
const finished = new Set(["succeeded", "failed", "cancelled"]);

export const load: PageServerLoad = async (event) => {
  const [waiting, queued, running, recent, budget] = await Promise.all([
    api<Jobs>(event, "GET", "/api/v1/admin/ingestion/jobs?state=estimated&limit=100"),
    api<Jobs>(event, "GET", "/api/v1/admin/ingestion/jobs?state=queued&limit=100"),
    api<Jobs>(event, "GET", "/api/v1/admin/ingestion/jobs?state=running&limit=100"),
    api<Jobs>(event, "GET", "/api/v1/admin/ingestion/jobs?limit=60"),
    api<{ currency: string }>(event, "GET", "/api/v1/admin/ai/budget"),
  ]);
  for (const r of [waiting, queued, running, recent, budget]) if (!r.ok) error(r.status, problemMessage(r.problem));
  const ok = <T>(r: { ok: true; data: T } | { ok: false }): T => (r as { data: T }).data;
  const done = ok(recent)
    .items.filter((j) => finished.has(j.state))
    .slice(0, 20);
  const active = [...ok(running).items, ...ok(queued).items];

  // What approving each waiting job would do, from the server; a job without one cannot be approved here.
  const previews = await Promise.all(
    ok(waiting).items.map(async (j) => {
      const p = await api<ApprovalPreview>(event, "GET", `/api/v1/admin/ingestion/jobs/${j.id}/preview`);
      return { ...j, preview: p.ok ? p.data : null };
    }),
  );

  // Titles of the books the jobs are for. A private book of another reader stays unnamed (P2).
  const all = [...previews, ...active, ...done];
  const titles: Record<string, { title: string; language: string | null } | null> = {};
  await Promise.all(
    [...new Set(all.map((j) => j.bookId))].map(async (id) => {
      const b = await api<Book>(event, "GET", `/api/v1/books/${encodeURIComponent(id)}`);
      titles[id] = b.ok ? { title: b.data.title, language: b.data.language } : null;
    }),
  );

  return { currency: ok(budget).currency, titles, waiting: previews, active, done };
};

const jobId = (v: FormDataEntryValue | null): string | null =>
  typeof v === "string" && /^[A-Za-z0-9-]{1,64}$/.test(v) ? v : null;
const revisionOf = (v: FormDataEntryValue | null): string | null =>
  typeof v === "string" && /^[A-Za-z0-9]{1,100}$/.test(v) ? v : null;

export const actions: Actions = {
  approve: async (event) => {
    const f = await event.request.formData();
    const id = jobId(f.get("id"));
    const revision = revisionOf(f.get("revision"));
    if (!id || !revision) return fail(400, { message: messages.fieldErrors["invalid"]! });
    const raw = f.get("ceiling");
    const text = typeof raw === "string" ? raw.trim() : "";
    const ceiling = text === "" ? undefined : Number(text);
    if (ceiling !== undefined && !(Number.isFinite(ceiling) && ceiling >= 0))
      return fail(400, { message: messages.jobInvalidCeiling, jobId: id });
    const r = await api(event, "POST", `/api/v1/admin/ingestion/jobs/${id}/approve`, {
      revision,
      ...(ceiling !== undefined ? { ceiling } : {}),
    });
    if (!r.ok)
      return fail(r.status, {
        message: r.problem.code === "ingestion.plan-changed" ? messages.jobPlanChanged : problemMessage(r.problem),
        jobId: id,
      });
    return { notice: messages.jobApproved };
  },
  cancel: async (event) => {
    const id = jobId((await event.request.formData()).get("id"));
    if (!id) return fail(400, { message: messages.fieldErrors["invalid"]! });
    const r = await api(event, "POST", `/api/v1/admin/ingestion/jobs/${id}/cancel`);
    if (!r.ok) return fail(r.status, { message: problemMessage(r.problem) });
    return { notice: messages.jobCancelled };
  },
  /** Approve exactly the search jobs the page showed, each at the revision shown; report any skipped. */
  approveShown: async (event) => {
    const f = await event.request.formData();
    const shown = f
      .getAll("job")
      .map((v) => (typeof v === "string" ? v.split(":") : []))
      .map(([id, rev]) => ({ id: jobId(id ?? null), revision: revisionOf(rev ?? null) }))
      .filter((x): x is { id: string; revision: string } => x.id !== null && x.revision !== null)
      .slice(0, 100);
    if (shown.length === 0) return fail(400, { message: messages.fieldErrors["invalid"]! });
    let approved = 0;
    let skipped = 0;
    for (const j of shown) {
      const r = await api(event, "POST", `/api/v1/admin/ingestion/jobs/${j.id}/approve`, { revision: j.revision });
      if (r.ok) approved++;
      else skipped++;
    }
    return skipped > 0
      ? fail(409, { message: messages.jobsApprovedSome(approved, skipped) })
      : { notice: messages.jobsApprovedAll(approved) };
  },
};
