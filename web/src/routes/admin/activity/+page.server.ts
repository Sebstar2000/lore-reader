// SPDX-License-Identifier: AGPL-3.0-only
// The activity log (SRV-39a): metadata only. Books added and reading sessions; never book, note or
// conversation text; a private book only as "private" with its owner and size, and no sessions in it. Admins can switch it off.
import { error, fail } from "@sveltejs/kit";
import { api } from "#lib/server/api.ts";
import { problemMessage } from "#lib/problem.ts";
import type { Actions, PageServerLoad } from "./$types";

export type ActivityBook = { id: string; title: string | null; private: false } | { private: true; sizeBytes: number };

export interface ActivityEntry {
  kind: "book-added" | "reading-session";
  at: string;
  userId: string | null;
  userName: string | null;
  book: ActivityBook;
  shelf?: "library" | "personal" | "shared";
  durationSeconds?: number;
  medium?: "reading" | "listening";
  range?: { fromPercent: number; toPercent: number };
}

interface Page {
  enabled: boolean;
  retentionDays: number;
  entries: ActivityEntry[];
  nextCursor: string | null;
}

export const load: PageServerLoad = async (event) => {
  const cursor = event.url.searchParams.get("cursor");
  const qs = new URLSearchParams({ limit: "50", ...(cursor ? { cursor } : {}) });
  const r = await api<Page>(event, "GET", `/api/v1/admin/activity?${qs}`);
  if (!r.ok) error(r.status, problemMessage(r.problem));
  return r.data;
};

export const actions: Actions = {
  toggle: async (event) => {
    const enabled = (await event.request.formData()).get("enabled") === "true";
    const r = await api(event, "PUT", "/api/v1/admin/activity/settings", { enabled });
    if (!r.ok) return fail(r.status, { message: problemMessage(r.problem) });
    return { saved: true };
  },
};
