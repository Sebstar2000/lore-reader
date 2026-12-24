// SPDX-License-Identifier: AGPL-3.0-only
// A book's page (WEB-13): its details, profile, cover, visibility, editing, the original file and deleting
// it, the reader's progress (M08) and a summary of their notes with export (M09); conversations with M14.
import { error, fail, redirect } from "@sveltejs/kit";
import { unavailableNotes } from "#lib/server/notes.ts";
import { api, apiRaw } from "#lib/server/api.ts";
import { metadataEdits, text } from "#lib/metadata-form.ts";
import { messages } from "#lib/messages.ts";
import { fieldErrors, problemMessage } from "#lib/problem.ts";
import type { Book, ProfileInfo } from "#lib/types.ts";
import type { ReadingState } from "#lib/reader/progress.ts";
import type { Actions, PageServerLoad, RequestEvent } from "./$types";

const path = (event: RequestEvent | Parameters<PageServerLoad>[0]): string =>
  `/api/v1/books/${encodeURIComponent(event.params.id)}`;

export const load: PageServerLoad = async (event) => {
  const owner = encodeURIComponent(event.locals.user?.id ?? "");
  const [book, profiles, reading, notes] = await Promise.all([
    api<Book>(event, "GET", path(event)),
    api<{ items: ProfileInfo[] }>(event, "GET", "/api/v1/profiles"),
    api<ReadingState>(event, "GET", `${path(event)}/reading?expectedOwner=${owner}`),
    api<{ counts: { total: number; needsRepair: number } }>(
      event,
      "GET",
      // Counts cover every item; the bookmark filter only keeps the list short.
      `/api/v1/annotations?bookId=${encodeURIComponent(event.params.id)}&kind=bookmark`,
    ),
  ]);
  if (!book.ok) {
    // A book the reader can no longer open: their notes on it are kept and shown (NOTE-40).
    const notes = book.status === 404 ? await unavailableNotes(event, event.params.id) : null;
    if (notes) redirect(303, notes);
    error(book.status === 404 ? 404 : book.status, problemMessage(book.problem));
  }
  type Deletion = { usersWithData: number; private: boolean; allowed: boolean };
  let deletion: Deletion | null = null;
  if (event.url.searchParams.get("delete") === "1") {
    const d = await api<Deletion>(event, "GET", `${path(event)}/deletion`);
    if (d.ok) deletion = d.data;
  }
  return {
    book: book.data,
    profiles: profiles.ok ? profiles.data.items : [],
    admin: event.locals.user?.role === "admin",
    deletion,
    // The reader's progress in this pass (M08); null when the book has no text yet.
    reading: reading.ok ? reading.data : null,
    startAgain: event.url.searchParams.get("startAgain") === "1",
    // The reader's notes on the book: how many, and how many need repair after a text change (NOTE-9).
    notes: notes.ok ? notes.data.counts : null,
  };
};

const failed = (p: { status: number; problem: Parameters<typeof problemMessage>[0] }) => {
  const fields: Record<string, string> = {};
  for (const [k, v] of Object.entries(fieldErrors(p.problem))) fields[k.split(".").pop()!] ??= v;
  return fail(p.status, { message: problemMessage(p.problem), fields });
};

export const actions: Actions = {
  details: async (event) => {
    const f = await event.request.formData();
    const current = await api<Book>(event, "GET", path(event));
    if (!current.ok) return failed(current);
    const b = current.data;
    if (Number(f.get("revision")) !== b.revision) return fail(409, { message: messages.preflightStale, fields: {} });
    const body: Record<string, unknown> = { revision: b.revision };
    const metadata = metadataEdits(f, b);
    if (Object.keys(metadata).length) body["metadata"] = metadata;
    if (f.has("rightsLabel")) {
      const label = text(f, "rightsLabel");
      const source = text(f, "rightsSource");
      const note = text(f, "rightsNote");
      if (label !== b.rights.label || source !== (b.rights.source ?? "") || note !== (b.rights.note ?? "")) {
        const rights: Record<string, string> = { label };
        if (source) rights["source"] = source;
        if (note) rights["note"] = note;
        if (b.rights.sourceId) rights["sourceId"] = b.rights.sourceId;
        body["rights"] = rights;
      }
    }
    if (f.has("wellKnownShown") && f.has("wellKnown") !== b.wellKnown) body["wellKnown"] = f.has("wellKnown");
    if (Object.keys(body).length === 1) return { saved: true };
    const r = await api<Book>(event, "PATCH", `${path(event)}/metadata`, body);
    if (!r.ok) return failed(r);
    return { saved: true };
  },
  profile: async (event) => {
    const f = await event.request.formData();
    const current = await api<Book>(event, "GET", path(event));
    if (!current.ok) return failed(current);
    // An unchanged policy with a new profile means "the new profile's default policy".
    const policy = text(f, "policy");
    const policyChanged = policy !== "" && policy !== current.data.profile.policy;
    const r = await api<Book>(event, "PUT", `${path(event)}/profile`, {
      profileId: text(f, "profileId") || null,
      ...(policyChanged ? { policy } : {}),
    });
    if (!r.ok) return failed(r);
    return { saved: true };
  },
  visibility: async (event) => {
    const v = text(await event.request.formData(), "visibility");
    const r = await api<Book>(event, "PUT", `${path(event)}/visibility`, { visibility: v });
    if (!r.ok) return failed(r);
    return { saved: true };
  },
  cover: async (event) => {
    const file = (await event.request.formData()).get("cover");
    if (!(file instanceof File) || file.size === 0) return fail(400, { message: messages.addNoFile, fields: {} });
    const r = await apiRaw<Book>(
      event,
      "PUT",
      `${path(event)}/cover`,
      new Uint8Array(await file.arrayBuffer()),
      file.type || "application/octet-stream",
    );
    if (!r.ok) return failed(r);
    return { saved: true };
  },
  coverChoice: async (event) => {
    const use = text(await event.request.formData(), "use");
    const r = await api<Book>(event, "PUT", `${path(event)}/cover/choice`, { use });
    if (!r.ok) return failed(r);
    return { saved: true };
  },
  // "Start again" (SYNC-25a): a new reading pass; the old one is kept with its progress and conversations.
  startAgain: async (event) => {
    const f = await event.request.formData();
    const r = await api<ReadingState>(event, "POST", `${path(event)}/reading/start-again`, {
      expectedOwner: event.locals.user?.id ?? "",
      baseRevision: Number(f.get("revision")),
      confirmed: true,
    });
    if (!r.ok) return failed(r);
    redirect(303, `/books/${encodeURIComponent(event.params.id)}`);
  },
  delete: async (event) => {
    const r = await api(event, "DELETE", path(event));
    if (!r.ok) return failed(r);
    redirect(303, "/");
  },
};
