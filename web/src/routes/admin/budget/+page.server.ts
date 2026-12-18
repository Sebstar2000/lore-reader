// SPDX-License-Identifier: AGPL-3.0-only
// The instance AI budget (WEB-46's instance part, brought forward from M28 as M28a): the monthly hard stop
// (AI-17, RL3, D27), spending this month by role from the call records (AI-25), and recent refusals.
// Per-user budgets arrive with the rest of WEB-46 at M28.
import { error, fail } from "@sveltejs/kit";
import { api } from "#lib/server/api.ts";
import { messages } from "#lib/messages.ts";
import { problemMessage } from "#lib/problem.ts";
import type { AiBudget } from "#lib/types.ts";
import type { Actions, PageServerLoad } from "./$types";

interface Summary {
  key: string | null;
  calls: number;
  cost: number;
}

interface CallRecord {
  id: string;
  at: string;
  role: string;
  outcome: string;
}

const refusals = new Set(["BudgetExceeded", "CapReached"]);

export const load: PageServerLoad = async (event) => {
  const budget = await api<AiBudget>(event, "GET", "/api/v1/admin/ai/budget");
  if (!budget.ok) error(budget.status, problemMessage(budget.problem));
  const from = encodeURIComponent(budget.data.periodStart);
  const [byRole, calls] = await Promise.all([
    api<{ items: Summary[] }>(event, "GET", `/api/v1/admin/ai/calls/summary?by=role&from=${from}`),
    api<{ items: CallRecord[] }>(event, "GET", "/api/v1/admin/ai/calls?limit=500"),
  ]);
  return {
    budget: budget.data,
    byRole: byRole.ok ? byRole.data.items.filter((r) => r.calls > 0) : [],
    refusals: calls.ok ? calls.data.items.filter((c) => refusals.has(c.outcome)).slice(0, 20) : [],
  };
};

export const actions: Actions = {
  save: async (event) => {
    const f = await event.request.formData();
    const limitText = f.get("limit");
    const currency = String(f.get("currency") ?? "")
      .trim()
      .toUpperCase();
    const limit = typeof limitText === "string" && limitText.trim() !== "" ? Number(limitText) : NaN;
    if (!(limit >= 0) || !/^[A-Z]{3}$/.test(currency))
      return fail(400, { message: messages.budgetInvalid, values: { limit: String(limitText ?? ""), currency } });
    const r = await api(event, "PATCH", "/api/v1/admin/ai/budget", {
      limit,
      currency,
      enabled: f.get("enabled") === "on",
    });
    if (!r.ok)
      return fail(r.status, { message: problemMessage(r.problem), values: { limit: String(limit), currency } });
    return { saved: true };
  },
};
