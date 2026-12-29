// SPDX-License-Identifier: AGPL-3.0-only
// Budgets (AI-17 to AI-23, RL3). Release 1 has one instance budget per calendar month (UTC) with a hard
// stop, in cost units of one instance currency. Before a call the layer reserves its worst-case cost;
// if the reservation does not fit, the call is refused and nothing is sent. After the call the
// reservation is settled to the actual cost. Spend lives in the database, so it survives restarts, and
// each reservation is one synchronous SQLite transaction, so parallel calls cannot overspend.
import type { DatabaseSync } from "node:sqlite";
import { transaction } from "../db/database.ts";
import { uuid7, type Clock, type Ids } from "../determinism.ts";
import type { Prices } from "./catalogue.ts";

export const MICROS = 1_000_000;

/**
 * The first-run default (AI-23): on, 5 units a month. Five US dollars covers a few novels prepared at the
 * D21 target and a household's conversations at the per-turn target, and stops a misconfiguration from
 * costing more. The admin confirms or changes it in setup.
 */
export const defaultInstanceBudget = { limitMicros: 5 * MICROS, currency: "USD" } as const;

/** Reservations not settled within this time (a crashed call) are released. */
const reservationTtlMs = 60 * 60 * 1000;

export interface BudgetView {
  id: string;
  scope: "instance";
  period: "month";
  unit: "cost";
  currency: string;
  limit: number;
  spent: number;
  reserved: number;
  enabled: boolean;
  periodStart: string;
  resetsAt: string;
}

interface Row {
  id: string;
  currency: string;
  limit_micros: number;
  enabled: number;
  period_start: string;
  spent_micros: number;
  reserved_micros: number;
}

export const INSTANCE_BUDGET_ID = "instance";

function monthStart(d: Date): string {
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1)).toISOString();
}

function nextMonth(iso: string): string {
  const d = new Date(iso);
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1)).toISOString();
}

/** Worst-case or actual cost of token counts at catalogue prices, in micro-units; null if unknown. */
export function costMicros(
  prices: Prices,
  t: { inputTokens: number; cachedTokens?: number; outputTokens: number },
): number | null {
  const cached = t.cachedTokens ?? 0;
  if (prices.input === null || prices.output === null) return null;
  const cachedPrice = cached > 0 ? (prices.cachedInput ?? prices.input) : 0;
  if (cachedPrice === null) return null;
  // Price per million tokens times tokens is micro-units. Round up, never down.
  return Math.ceil((t.inputTokens - cached) * prices.input + cached * cachedPrice + t.outputTokens * prices.output);
}

export class BudgetExceededError extends Error {
  readonly resetsAt: string;
  constructor(message: string, resetsAt: string) {
    super(message);
    this.name = "BudgetExceededError";
    this.resetsAt = resetsAt;
  }
}

export class Budgets {
  private readonly db: DatabaseSync;
  private readonly clock: Clock;
  private readonly ids: Ids;

  constructor(db: DatabaseSync, clock: Clock, ids: Ids) {
    this.db = db;
    this.clock = clock;
    this.ids = ids;
  }

  /** Create the instance budget at first run, switched on with the default (AI-23). */
  ensureInstance(): void {
    const now = this.clock.now();
    this.db
      .prepare(
        `INSERT INTO budgets (id, scope, period, unit, currency, limit_micros, enabled, period_start, updated_at)
         VALUES (?, 'instance', 'month', 'cost', ?, ?, 1, ?, ?) ON CONFLICT DO NOTHING`,
      )
      .run(
        INSTANCE_BUDGET_ID,
        defaultInstanceBudget.currency,
        defaultInstanceBudget.limitMicros,
        monthStart(now),
        now.toISOString(),
      );
  }

  /** Start a new period when the month has turned, and release reservations past their expiry. */
  private roll(): void {
    const now = this.clock.now();
    const start = monthStart(now);
    const nowIso = now.toISOString();
    transaction(this.db, () => {
      const expired = this.db
        .prepare(
          `SELECT id, budget_id, amount_micros FROM budget_reservations
           WHERE settled_at IS NULL AND expired_at IS NULL AND expires_at <= ?`,
        )
        .all(nowIso) as { id: string; budget_id: string; amount_micros: number }[];
      for (const r of expired) {
        // The hold is released, but the reservation stays open: if its call does finish, settle()
        // still counts what it spent.
        this.db.prepare(`UPDATE budget_reservations SET expired_at = ? WHERE id = ?`).run(nowIso, r.id);
        this.db
          .prepare(`UPDATE budgets SET reserved_micros = MAX(0, reserved_micros - ?) WHERE id = ?`)
          .run(r.amount_micros, r.budget_id);
      }
      this.db
        .prepare(`UPDATE budgets SET period_start = ?, spent_micros = 0, updated_at = ? WHERE period_start < ?`)
        .run(start, nowIso, start);
    });
  }

  instance(): BudgetView {
    this.roll();
    const r = this.db.prepare(`SELECT * FROM budgets WHERE id = ?`).get(INSTANCE_BUDGET_ID) as Row | undefined;
    if (!r) {
      this.ensureInstance();
      return this.instance();
    }
    return {
      id: r.id,
      scope: "instance",
      period: "month",
      unit: "cost",
      currency: r.currency,
      limit: r.limit_micros / MICROS,
      spent: r.spent_micros / MICROS,
      reserved: r.reserved_micros / MICROS,
      enabled: r.enabled === 1,
      periodStart: r.period_start,
      resetsAt: nextMonth(r.period_start),
    };
  }

  setInstance(p: { limit?: number; enabled?: boolean; currency?: string }): BudgetView {
    const cur = this.instance();
    this.db
      .prepare(`UPDATE budgets SET limit_micros = ?, enabled = ?, currency = ?, updated_at = ? WHERE id = ?`)
      .run(
        Math.round((p.limit ?? cur.limit) * MICROS),
        (p.enabled ?? cur.enabled) ? 1 : 0,
        p.currency ?? cur.currency,
        this.clock.now().toISOString(),
        INSTANCE_BUDGET_ID,
      );
    return this.instance();
  }

  /**
   * Reserve `amount` micro-units against every applicable budget (AI-18). `null` (unknown price) is
   * refused while a budget is on: an unknown cost cannot be shown to fit (RL3). Returns the reservation
   * id. Throws BudgetExceededError, and nothing is reserved, when it does not fit.
   */
  reserve(amount: number | null, owner: string): string {
    this.roll();
    const now = this.clock.now();
    return transaction(this.db, () => {
      const r = this.db.prepare(`SELECT * FROM budgets WHERE id = ?`).get(INSTANCE_BUDGET_ID) as unknown as Row;
      const resetsAt = nextMonth(r.period_start);
      if (r.enabled === 1) {
        if (amount === null) {
          throw new BudgetExceededError(
            "the model's prices are unknown, so the call cannot be checked against the budget (set its prices; 0 for a free local model)",
            resetsAt,
          );
        }
        if (r.spent_micros + r.reserved_micros + amount > r.limit_micros) {
          throw new BudgetExceededError(
            `the instance budget for this month is used up; it resets at ${resetsAt}`,
            resetsAt,
          );
        }
      }
      const id = uuid7(this.ids, now);
      const held = amount ?? 0;
      this.db
        .prepare(
          `INSERT INTO budget_reservations (id, budget_id, amount_micros, owner, created_at, expires_at)
           VALUES (?, ?, ?, ?, ?, ?)`,
        )
        .run(
          id,
          INSTANCE_BUDGET_ID,
          held,
          owner,
          now.toISOString(),
          new Date(now.getTime() + reservationTtlMs).toISOString(),
        );
      this.db
        .prepare(`UPDATE budgets SET reserved_micros = reserved_micros + ? WHERE id = ?`)
        .run(held, INSTANCE_BUDGET_ID);
      return id;
    });
  }

  /** Settle a reservation to the actual cost (AI-18). Settling twice does nothing. */
  settle(reservationId: string, cost: number): void {
    // Spending only ever goes up: a bad figure never gives money back.
    const actual = Number.isFinite(cost) ? Math.max(0, cost) : 0;
    const now = this.clock.now().toISOString();
    transaction(this.db, () => {
      const r = this.db
        .prepare(
          `SELECT budget_id, amount_micros, expired_at FROM budget_reservations WHERE id = ? AND settled_at IS NULL`,
        )
        .get(reservationId) as { budget_id: string; amount_micros: number; expired_at: string | null } | undefined;
      if (!r) return;
      const held = r.expired_at === null ? r.amount_micros : 0;
      this.db
        .prepare(`UPDATE budget_reservations SET settled_micros = ?, settled_at = ? WHERE id = ?`)
        .run(actual, now, reservationId);
      this.db
        .prepare(
          `UPDATE budgets SET reserved_micros = MAX(0, reserved_micros - ?), spent_micros = spent_micros + ?, updated_at = ? WHERE id = ?`,
        )
        .run(held, actual, now, r.budget_id);
    });
  }
}
