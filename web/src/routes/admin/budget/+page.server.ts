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

export const load: PageServerLoad = async (event) => {
  const budget = await api<AiBudget>(event, "GET", "/api/v1/admin/ai/budget");
  if (!budget.ok) error(budget.status, problemMessage(budget.problem));
  const from = encodeURIComponent(budget.data.periodStart);
  const [byRole, refused] = await Promise.all([
    api<{ items: Summary[] }>(event, "GET", `/api/v1/admin/ai/calls/summary?by=role&from=${from}`),
    // Asked for by outcome, so refusals are never pushed out by a burst of successful calls.
    api<{ items: CallRecord[] }>(event, "GET", "/api/v1/admin/ai/calls?outcome=BudgetExceeded,CapReached&limit=20"),
  ]);
  // A failed query shows as unavailable, never as "nothing happened".
  return {
    budget: budget.data,
    byRole: byRole.ok ? byRole.data.items.filter((r) => r.calls > 0) : null,
    refusals: refused.ok ? refused.data.items : null,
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
    const enabled = f.get("enabled") === "on";
    // A refused form keeps all three fields as sent, the hard stop included.
    const values = { limit: typeof limitText === "string" ? limitText : "", currency, enabled };
    if (!(Number.isFinite(limit) && limit >= 0) || !/^[A-Z]{3}$/.test(currency))
      return fail(400, { message: messages.budgetInvalid, values });
    const r = await api(event, "PATCH", "/api/v1/admin/ai/budget", { limit, currency, enabled });
    if (!r.ok) return fail(r.status, { message: problemMessage(r.problem), values });
    return { saved: true };
  },
};
