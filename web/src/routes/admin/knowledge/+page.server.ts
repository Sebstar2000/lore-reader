// SPDX-License-Identifier: AGPL-3.0-only
// Book knowledge (part of WEB-47, ahead of M28): every book's knowledge facets with their state, and a way
// for an admin to plan a run for one (ING-11: an admin starting a run is not held at the automatic tier).
// Planning never approves: the run then waits on the AI jobs page with its estimate and approval preview,
// so the full-text notice and the spending cap stay where they are (ING-12, ING-14, D27).
import { error, fail } from "@sveltejs/kit";
import { api } from "#lib/server/api.ts";
import { messages } from "#lib/messages.ts";
import { problemMessage } from "#lib/problem.ts";
import type { Book, FacetCapability, ProfileInfo } from "#lib/types.ts";
import type { Actions, PageServerLoad } from "./$types";

/** Facets that describe structure, not knowledge: they have no run of their own to plan. */
const structureFacets = new Set(["prose", "units", "verse", "script"]);
const maxBooks = 200;

export const load: PageServerLoad = async (event) => {
  const books: Book[] = [];
  let cursor: string | null = null;
  do {
    const q: string = `/api/v1/books?sort=title&limit=100${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`;
    const r = await api<{ items: Book[]; nextCursor: string | null }>(event, "GET", q);
    if (!r.ok) error(r.status, problemMessage(r.problem));
    books.push(...r.data.items);
    cursor = r.data.nextCursor;
  } while (cursor && books.length < maxBooks);
  const profiles = await api<{ items: ProfileInfo[] }>(event, "GET", "/api/v1/profiles");
  const labels = new Map((profiles.ok ? profiles.data.items : []).map((p) => [p.id, p.label]));

  const rows = await Promise.all(
    books.slice(0, maxBooks).map(async (b) => {
      const facets = b.profile.facets.filter((f) => !structureFacets.has(f));
      const cap = facets.length
        ? await api<FacetCapability>(event, "GET", `/api/v1/books/${encodeURIComponent(b.id)}/capability`)
        : null;
      return {
        id: b.id,
        title: b.title,
        language: b.language,
        profile: b.profile.profileId ? (labels.get(b.profile.profileId) ?? b.profile.profileId) : null,
        tier: cap?.ok ? cap.data.tier : b.capability.tier,
        facets: facets.map((f) => ({ facet: f, status: cap?.ok ? (cap.data.facets[f] ?? null) : null })),
      };
    }),
  );
  return { books: rows, truncated: cursor !== null };
};

const idOf = (v: FormDataEntryValue | null): string | null =>
  typeof v === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(v) ? v : null;
const facetOf = (v: FormDataEntryValue | null): string | null =>
  typeof v === "string" && /^[a-z][a-z0-9-]{0,40}$/.test(v) ? v : null;

export const actions: Actions = {
  plan: async (event) => {
    const f = await event.request.formData();
    const book = idOf(f.get("book"));
    const facet = facetOf(f.get("facet"));
    if (!book || !facet) return fail(400, { message: messages.fieldErrors["invalid"]! });
    const r = await api<{ id: string; state: string }>(
      event,
      "POST",
      `/api/v1/admin/books/${book}/ingestion/${facet}/plan`,
      {},
    );
    if (!r.ok)
      return fail(r.status, {
        message: r.problem.code === "ingestion.no-binding" ? messages.knowledgeNoBinding : problemMessage(r.problem),
        book,
      });
    return {
      notice: r.data.state === "estimated" ? messages.knowledgePlanned : messages.knowledgePlannedStarted,
      book,
    };
  },
};
