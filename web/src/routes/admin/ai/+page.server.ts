// SPDX-License-Identifier: AGPL-3.0-only
// AI providers (WEB-45, brought forward from M28 as M28a): providers with write-only keys (P5, AI-29, AI-30),
// the model for each role with the catalogue's data notes on binding (AI-36), and a test per role (AI-28).
// Everything goes through the admin API; a key travels from the form to the API once and is never sent back
// to the page, not even when the form is refused.
import { error, fail } from "@sveltejs/kit";
import { api } from "#lib/server/api.ts";
import { fieldErrors, problemMessage } from "#lib/problem.ts";
import { messages } from "#lib/messages.ts";
import type { AiModel, AiRole, AiSettings, AiTestResult, Problem } from "#lib/types.ts";
import type { Actions, PageServerLoad } from "./$types";

/** The roles Release 1 can bind; narration and alignment have no adapter yet (D18). */
const pageRoles: AiRole[] = ["chat", "extract", "embed", "judge"];

export const load: PageServerLoad = async (event) => {
  const [settings, models, library] = await Promise.all([
    api<AiSettings>(event, "GET", "/api/v1/admin/ai"),
    api<{ items: AiModel[] }>(event, "GET", "/api/v1/admin/ai/models"),
    api<{ aiCheck: boolean }>(event, "GET", "/api/v1/admin/library-settings"),
  ]);
  if (!settings.ok) error(settings.status, problemMessage(settings.problem));
  if (!models.ok) error(models.status, problemMessage(models.problem));
  if (!library.ok) error(library.status, problemMessage(library.problem));
  const s = settings.data;
  return {
    providers: s.providers,
    bindings: Object.fromEntries(s.bindings.map((b) => [b.role, b])) as Partial<
      Record<AiRole, AiSettings["bindings"][number]>
    >,
    available: s.roles,
    suggested: s.suggested,
    warnings: s.warnings,
    // Whether samples of every added book go to the `extract` model (LIB-22).
    aiCheck: library.data.aiCheck,
    currency: s.budget.currency,
    roles: pageRoles,
    models: models.data.items.map((m) => ({
      id: m.id,
      model: m.model,
      builtIn: m.adapter === "in-process",
      roles: m.roles,
      prices: m.prices,
      data: m.data,
    })),
  };
};

const id = (v: FormDataEntryValue | null): string | null =>
  typeof v === "string" && /^[A-Za-z0-9-]{1,64}$/.test(v) ? v : null;

const roleOf = (v: FormDataEntryValue | null): AiRole | null =>
  typeof v === "string" && (pageRoles as string[]).includes(v) ? (v as AiRole) : null;

const text = (v: FormDataEntryValue | null): string => (typeof v === "string" ? v : "");

const refused = (p: Problem, extra: Record<string, unknown> = {}) =>
  fail(p.status >= 400 && p.status < 600 ? p.status : 400, { message: problemMessage(p), ...extra });

export const actions: Actions = {
  addProvider: async (event) => {
    const f = await event.request.formData();
    const name = text(f.get("name")).trim();
    const baseUrl = text(f.get("baseUrl")).trim();
    const apiKey = text(f.get("apiKey")).trim();
    const noStore = f.get("noStore") === "on";
    const r = await api<{ name: string }>(event, "POST", "/api/v1/admin/ai/providers", {
      name,
      baseUrl,
      noStore,
      ...(apiKey ? { apiKey } : {}),
    });
    // The key is left out of what goes back to the page: the admin pastes it again.
    if (!r.ok)
      return refused(r.problem, { add: { fields: fieldErrors(r.problem), values: { name, baseUrl, noStore } } });
    return { notice: messages.aiAdded(r.data.name) };
  },

  saveKey: async (event) => {
    const f = await event.request.formData();
    const pid = id(f.get("id"));
    const value = text(f.get("key")).trim();
    if (!pid) return fail(400, { message: messages.fieldErrors["invalid"]! });
    if (!value) return fail(400, { message: messages.aiKeyMissing });
    const r = await api(event, "PUT", `/api/v1/admin/ai/providers/${pid}/secret`, { value });
    if (!r.ok) return refused(r.problem);
    return { notice: messages.aiKeySaved(text(f.get("name"))) };
  },

  removeKey: async (event) => {
    const f = await event.request.formData();
    const pid = id(f.get("id"));
    if (!pid) return fail(400, { message: messages.fieldErrors["invalid"]! });
    const r = await api(event, "DELETE", `/api/v1/admin/ai/providers/${pid}/secret`);
    if (!r.ok) return refused(r.problem);
    return { notice: messages.aiKeyRemoved(text(f.get("name"))) };
  },

  toggle: async (event) => {
    const f = await event.request.formData();
    const pid = id(f.get("id"));
    if (!pid) return fail(400, { message: messages.fieldErrors["invalid"]! });
    const r = await api<{ name: string }>(event, "PATCH", `/api/v1/admin/ai/providers/${pid}`, {
      enabled: f.get("enabled") === "true",
    });
    if (!r.ok) return refused(r.problem);
    return { notice: messages.aiProviderSaved(r.data.name) };
  },

  bind: async (event) => {
    const f = await event.request.formData();
    const role = roleOf(f.get("role"));
    if (!role) return fail(400, { message: messages.fieldErrors["invalid"]! });
    const target = text(f.get("provider"));
    const modelId = text(f.get("model"));
    const values = { provider: target, model: modelId };
    // Settings and fallbacks set through the API stay: this page changes only the primary target.
    const current = await api<AiSettings>(event, "GET", "/api/v1/admin/ai");
    if (!current.ok) return refused(current.problem);
    const existing = current.data.bindings.find((b) => b.role === role);
    // The acknowledgement counts only for the target whose notes were shown: if the admin switched the
    // provider or model after reading them, the API asks again with the new target's notes (AI-36).
    const acked = f.get("ack") === "on" && text(f.get("ackProvider")) === target && text(f.get("ackModel")) === modelId;
    const r = await api(event, "PUT", `/api/v1/admin/ai/bindings/${role}`, {
      providerId: target === "builtin" ? null : target,
      modelId,
      settings: existing?.settings ?? {},
      fallbacks: existing?.fallbacks ?? [],
      ...(acked ? { acknowledgeDataPolicy: true } : {}),
    });
    if (r.ok) return { notice: messages.aiBindSaved(messages.aiRole[role]!) };
    if (r.problem.code === "ai.data-ack-required") {
      const data = (r.problem as Problem & { data?: AiModel["data"] }).data ?? null;
      return fail(409, { ack: { role, data, provider: target, model: modelId }, values });
    }
    const wrongTarget = (r.problem.fields ?? []).some(
      (x) => x.path.endsWith("providerId") || x.path.endsWith("modelId"),
    );
    return fail(r.status, {
      message: wrongTarget ? messages.aiBindWrongProvider : problemMessage(r.problem),
      bindRole: role,
      values,
    });
  },

  unbind: async (event) => {
    const role = roleOf((await event.request.formData()).get("role"));
    if (!role) return fail(400, { message: messages.fieldErrors["invalid"]! });
    const r = await api(event, "DELETE", `/api/v1/admin/ai/bindings/${role}`);
    if (!r.ok) return refused(r.problem);
    return { notice: messages.aiBindRemoved(messages.aiRole[role]!) };
  },

  test: async (event) => {
    const role = roleOf((await event.request.formData()).get("role"));
    if (!role) return fail(400, { message: messages.fieldErrors["invalid"]! });
    const r = await api<AiTestResult>(event, "POST", `/api/v1/admin/ai/bindings/${role}/test`);
    if (!r.ok) return refused(r.problem);
    return { test: r.data };
  },
};
