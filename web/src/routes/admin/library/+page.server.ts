// SPDX-License-Identifier: AGPL-3.0-only
// Library settings (SRV-41): who may add library books, the upload limit, the private-shelf quota and
// the free-space warning; plus the bundled public-domain sample books.
import { error, fail } from "@sveltejs/kit";
import { api } from "#lib/server/api.ts";
import { messages } from "#lib/messages.ts";
import { problemMessage } from "#lib/problem.ts";
import type { Actions, PageServerLoad } from "./$types";

interface LibrarySettings {
  membersMayAdd: boolean;
  aiCheck: boolean;
  uploadLimitBytes: number;
  maxUploadBytes: number;
  privateQuotaBytes: number;
  freeSpaceWarningBytes: number;
}

interface Sample {
  id: string;
  title: string;
  authors: string[];
  firstPublished: number;
}

const MB = 1000 * 1000;
const GB = 1000 * MB;

export const load: PageServerLoad = async (event) => {
  const [settings, samples] = await Promise.all([
    api<LibrarySettings>(event, "GET", "/api/v1/admin/library-settings"),
    api<{ items: Sample[] }>(event, "GET", "/api/v1/admin/sample-books"),
  ]);
  if (!settings.ok) error(settings.status, problemMessage(settings.problem));
  const s = settings.data;
  return {
    settings: {
      membersMayAdd: s.membersMayAdd,
      aiCheck: s.aiCheck,
      maxUploadBytes: s.maxUploadBytes,
      uploadLimitMb: Math.round(s.uploadLimitBytes / MB),
      privateQuotaMb: Math.round(s.privateQuotaBytes / MB),
      freeSpaceWarningGb: Math.round((s.freeSpaceWarningBytes / GB) * 10) / 10,
    },
    samples: samples.ok ? samples.data.items : [],
  };
};

/** A non-negative number from a form field, or null when it is not one. */
function amount(f: FormData, name: string): number | null {
  const v = f.get(name);
  if (typeof v !== "string" || v.trim() === "") return null;
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

export const actions: Actions = {
  save: async (event) => {
    const f = await event.request.formData();
    const upload = amount(f, "uploadLimitMb");
    const quota = amount(f, "privateQuotaMb");
    const warn = amount(f, "freeSpaceWarningGb");
    if (upload === null || quota === null || warn === null) return fail(400, { message: messages.settingsInvalid });
    const r = await api(event, "PUT", "/api/v1/admin/library-settings", {
      membersMayAdd: f.get("membersMayAdd") === "on",
      aiCheck: f.get("aiCheck") === "on",
      uploadLimitBytes: Math.round(upload * MB),
      privateQuotaBytes: Math.round(quota * MB),
      freeSpaceWarningBytes: Math.round(warn * GB),
    });
    if (!r.ok) return fail(r.status, { message: problemMessage(r.problem) });
    return { saved: true };
  },
  sample: async (event) => {
    const id = (await event.request.formData()).get("id");
    if (typeof id !== "string" || !/^[a-z0-9-]+$/.test(id)) return fail(400, { message: "" });
    const r = await api<{ bookId: string }>(event, "POST", "/api/v1/admin/sample-books", { id });
    if (r.ok) return { sample: { bookId: r.data.bookId, message: messages.sampleAdded } };
    if (r.problem.code === "import.duplicate" && r.problem.bookId) {
      return { sample: { bookId: r.problem.bookId, message: messages.sampleAlready } };
    }
    return fail(r.status, { message: problemMessage(r.problem) });
  },
};
