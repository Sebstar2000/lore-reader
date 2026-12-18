// SPDX-License-Identifier: AGPL-3.0-only
// AI jobs and approvals (WEB-47 in part, brought forward from M28 as M28a): runs waiting for approval with
// their cost estimate (ING-12, ING-14), approval with an optional spending cap, cancel, what is running, and
// recent runs with actual against estimate (ING-15). Search-index runs (embeddings) are jobs too and can be
// approved together (ING-14 for passages). Retry and connected workers arrive with the rest of WEB-47 at M28.
//
// Before approval the page says when the run sends a book's full text to a provider that is not on this
// machine or network (D27).
import { error, fail } from "@sveltejs/kit";
import { api } from "#lib/server/api.ts";
import { isLocalAddress } from "#lib/format.ts";
import { messages } from "#lib/messages.ts";
import { problemMessage } from "#lib/problem.ts";
import type { AiSettings, Book, IngestionJob } from "#lib/types.ts";
import type { Actions, PageServerLoad } from "./$types";

type Jobs = { items: IngestionJob[] };
const finished = new Set(["succeeded", "failed", "cancelled"]);

export const load: PageServerLoad = async (event) => {
  const [waiting, queued, running, recent, settings] = await Promise.all([
    api<Jobs>(event, "GET", "/api/v1/admin/ingestion/jobs?state=estimated&limit=100"),
    api<Jobs>(event, "GET", "/api/v1/admin/ingestion/jobs?state=queued&limit=100"),
    api<Jobs>(event, "GET", "/api/v1/admin/ingestion/jobs?state=running&limit=100"),
    api<Jobs>(event, "GET", "/api/v1/admin/ingestion/jobs?limit=60"),
    api<AiSettings>(event, "GET", "/api/v1/admin/ai"),
  ]);
  for (const r of [waiting, queued, running, recent, settings]) if (!r.ok) error(r.status, problemMessage(r.problem));
  const ok = <T>(r: { ok: true; data: T } | { ok: false }): T => (r as { data: T }).data;
  const ai = ok(settings);
  const done = ok(recent)
    .items.filter((j) => finished.has(j.state))
    .slice(0, 20);
  const active = [...ok(running).items, ...ok(queued).items];
  const all = [...ok(waiting).items, ...active, ...done];

  // Titles of the books the jobs are for. A private book of another reader stays unnamed (P2).
  const titles: Record<string, { title: string; language: string | null } | null> = {};
  await Promise.all(
    [...new Set(all.map((j) => j.bookId))].map(async (id) => {
      const b = await api<Book>(event, "GET", `/api/v1/books/${encodeURIComponent(id)}`);
      titles[id] = b.ok ? { title: b.data.title, language: b.data.language } : null;
    }),
  );

  /** The remote provider a waiting run would send the book to, if any (D27). */
  const sendsTo = (j: IngestionJob): string | null => {
    for (const role of new Set((j.estimate?.perPass ?? []).map((p) => p.role))) {
      const b = ai.bindings.find((x) => x.role === role);
      const p = b?.providerId ? ai.providers.find((x) => x.id === b.providerId) : undefined;
      if (p && !isLocalAddress(p.baseUrl)) return p.name;
    }
    return null;
  };

  return {
    currency: ai.budget.currency,
    titles,
    waiting: ok(waiting).items.map((j) => ({ ...j, sendsTo: sendsTo(j) })),
    active,
    done,
  };
};

const jobId = (v: FormDataEntryValue | null): string | null =>
  typeof v === "string" && /^[A-Za-z0-9-]{1,64}$/.test(v) ? v : null;

export const actions: Actions = {
  approve: async (event) => {
    const f = await event.request.formData();
    const id = jobId(f.get("id"));
    if (!id) return fail(400, { message: messages.fieldErrors["invalid"]! });
    const raw = f.get("ceiling");
    const text = typeof raw === "string" ? raw.trim() : "";
    const ceiling = text === "" ? undefined : Number(text);
    if (ceiling !== undefined && !(ceiling >= 0)) return fail(400, { message: messages.jobInvalidCeiling, jobId: id });
    const r = await api(
      event,
      "POST",
      `/api/v1/admin/ingestion/jobs/${id}/approve`,
      ceiling !== undefined ? { ceiling } : {},
    );
    if (!r.ok) return fail(r.status, { message: problemMessage(r.problem), jobId: id });
    return { notice: messages.jobApproved };
  },
  cancel: async (event) => {
    const id = jobId((await event.request.formData()).get("id"));
    if (!id) return fail(400, { message: messages.fieldErrors["invalid"]! });
    const r = await api(event, "POST", `/api/v1/admin/ingestion/jobs/${id}/cancel`);
    if (!r.ok) return fail(r.status, { message: problemMessage(r.problem) });
    return { notice: messages.jobCancelled };
  },
  approveSearch: async (event) => {
    const r = await api<{ approved: string[] }>(event, "POST", "/api/v1/admin/ai/passages/approve", {});
    if (!r.ok) return fail(r.status, { message: problemMessage(r.problem) });
    return { notice: messages.jobsApprovedAll(r.data.approved.length) };
  },
};
