// SPDX-License-Identifier: AGPL-3.0-only
// Call records (AI-24, AI-25): one per call, retry, fallback and refusal before sending. They hold
// metadata only, never prompt or response content, secrets or user messages (AI-I5).
import type { DatabaseSync } from "node:sqlite";
import { transaction } from "../db/database.ts";
import { uuid7, type Clock, type Ids } from "../determinism.ts";
import { MICROS } from "./budget.ts";

export interface CallRecordInput {
  role: string;
  bindingRole?: string | null;
  providerId?: string | null;
  adapter?: string | null;
  model?: string | null;
  purpose: string;
  purposeRef?: string | null;
  payerUserId?: string | null;
  bookId?: string | null;
  inputTokens?: number | null;
  cachedTokens?: number | null;
  outputTokens?: number | null;
  /** Of the output, tokens spent reasoning (thinking models), when reported. */
  reasoningTokens?: number | null;
  tokensExact?: boolean;
  estimatedMicros?: number | null;
  actualMicros?: number | null;
  firstTokenMs?: number | null;
  latencyMs?: number | null;
  /** `ok` or the typed error code. */
  outcome: string;
  finishReason?: string | null;
  retryOf?: string | null;
  fallbackFrom?: string | null;
  replayed?: boolean;
  requestHash?: string | null;
}

export interface CallRecordView {
  id: string;
  at: string;
  role: string;
  providerId: string | null;
  adapter: string | null;
  model: string | null;
  purpose: string;
  purposeRef: string | null;
  payerUserId: string | null;
  bookId: string | null;
  inputTokens: number | null;
  cachedTokens: number | null;
  outputTokens: number | null;
  reasoningTokens: number | null;
  tokensExact: boolean;
  estimatedCost: number | null;
  actualCost: number | null;
  firstTokenMs: number | null;
  latencyMs: number | null;
  outcome: string;
  finishReason: string | null;
  retryOf: string | null;
  fallbackFrom: string | null;
  replayed: boolean;
}

export interface RecordFilter {
  from?: string | undefined;
  to?: string | undefined;
  role?: string | undefined;
  model?: string | undefined;
  purpose?: string | undefined;
  payerUserId?: string | undefined;
  /** Only records with one of these outcomes (`ok` or typed error codes). */
  outcomes?: string[] | undefined;
}

export const groupings = ["day", "role", "model", "purpose", "user"] as const;
export type Grouping = (typeof groupings)[number];

export interface AggregateRow {
  key: string | null;
  calls: number;
  inputTokens: number;
  cachedTokens: number;
  outputTokens: number;
  cost: number;
}

/** Records older than this are folded into daily totals and deleted (AI-25). */
export const defaultRetentionDays = 90;

interface Row {
  id: string;
  at: string;
  role: string;
  provider_id: string | null;
  adapter: string | null;
  model: string | null;
  purpose: string;
  purpose_ref: string | null;
  payer_user_id: string | null;
  book_id: string | null;
  input_tokens: number | null;
  cached_tokens: number | null;
  output_tokens: number | null;
  reasoning_tokens: number | null;
  tokens_exact: number;
  estimated_micros: number | null;
  actual_micros: number | null;
  first_token_ms: number | null;
  latency_ms: number | null;
  outcome: string;
  finish_reason: string | null;
  retry_of: string | null;
  fallback_from: string | null;
  replayed: number;
}

const viewOf = (r: Row): CallRecordView => ({
  id: r.id,
  at: r.at,
  role: r.role,
  providerId: r.provider_id,
  adapter: r.adapter,
  model: r.model,
  purpose: r.purpose,
  purposeRef: r.purpose_ref,
  payerUserId: r.payer_user_id,
  bookId: r.book_id,
  inputTokens: r.input_tokens,
  cachedTokens: r.cached_tokens,
  outputTokens: r.output_tokens,
  reasoningTokens: r.reasoning_tokens,
  tokensExact: r.tokens_exact === 1,
  estimatedCost: r.estimated_micros === null ? null : r.estimated_micros / MICROS,
  actualCost: r.actual_micros === null ? null : r.actual_micros / MICROS,
  firstTokenMs: r.first_token_ms,
  latencyMs: r.latency_ms,
  outcome: r.outcome,
  finishReason: r.finish_reason,
  retryOf: r.retry_of,
  fallbackFrom: r.fallback_from,
  replayed: r.replayed === 1,
});

function where(f: RecordFilter): { sql: string; args: string[] } {
  const parts: string[] = [];
  const args: string[] = [];
  const add = (sql: string, v: string | undefined): void => {
    if (v === undefined) return;
    parts.push(sql);
    args.push(v);
  };
  add("at >= ?", f.from);
  add("at < ?", f.to);
  add("role = ?", f.role);
  add("model = ?", f.model);
  add("purpose = ?", f.purpose);
  add("payer_user_id = ?", f.payerUserId);
  if (f.outcomes?.length) {
    parts.push(`outcome IN (${f.outcomes.map(() => "?").join(", ")})`);
    args.push(...f.outcomes);
  }
  return { sql: parts.length ? `WHERE ${parts.join(" AND ")}` : "", args };
}

const groupColumn: Record<Grouping, string> = {
  day: "substr(at, 1, 10)",
  role: "role",
  model: "model",
  purpose: "purpose",
  user: "payer_user_id",
};

/** Outcomes of calls refused before anything was sent (preflight): they cost nothing (ING-15). */
const refusedOutcomes = [
  "'CapReached'",
  "'BudgetExceeded'",
  "'PolicyBlocked'",
  "'NotConfigured'",
  "'ContextTooLong'",
].join(", ");

export class CallRecords {
  private readonly db: DatabaseSync;
  private readonly clock: Clock;
  private readonly ids: Ids;

  constructor(db: DatabaseSync, clock: Clock, ids: Ids) {
    this.db = db;
    this.clock = clock;
    this.ids = ids;
  }

  write(r: CallRecordInput): string {
    const now = this.clock.now();
    const id = uuid7(this.ids, now);
    this.db
      .prepare(
        `INSERT INTO call_records (id, at, role, binding_role, provider_id, adapter, model, purpose, purpose_ref,
           payer_user_id, book_id, input_tokens, cached_tokens, output_tokens, tokens_exact, estimated_micros,
           actual_micros, first_token_ms, latency_ms, outcome, finish_reason, retry_of, fallback_from, replayed,
           request_hash, reasoning_tokens)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        now.toISOString(),
        r.role,
        r.bindingRole ?? null,
        r.providerId ?? null,
        r.adapter ?? null,
        r.model ?? null,
        r.purpose,
        r.purposeRef ?? null,
        r.payerUserId ?? null,
        r.bookId ?? null,
        r.inputTokens ?? null,
        r.cachedTokens ?? null,
        r.outputTokens ?? null,
        r.tokensExact ? 1 : 0,
        r.estimatedMicros ?? null,
        r.actualMicros ?? null,
        r.firstTokenMs ?? null,
        r.latencyMs ?? null,
        r.outcome,
        r.finishReason ?? null,
        r.retryOf ?? null,
        r.fallbackFrom ?? null,
        r.replayed ? 1 : 0,
        r.requestHash ?? null,
        r.reasoningTokens ?? null,
      );
    return id;
  }

  /** Newest first (in write order), optionally after the record with id `before`. */
  list(f: RecordFilter, limit = 100, before?: string): CallRecordView[] {
    const w = where(f);
    const extra = before ? `${w.sql ? " AND" : "WHERE"} rowid < (SELECT rowid FROM call_records WHERE id = ?)` : "";
    const args = before ? [...w.args, before] : w.args;
    return (
      this.db
        .prepare(`SELECT * FROM call_records ${w.sql}${extra} ORDER BY rowid DESC LIMIT ?`)
        .all(...args, limit) as unknown as Row[]
    ).map(viewOf);
  }

  /** A marker for "records written after now" (see `since`). */
  mark(): number {
    return (this.db.prepare(`SELECT COALESCE(MAX(rowid), 0) AS m FROM call_records`).get() as { m: number }).m;
  }

  /** Records written after a mark, oldest first. */
  since(mark: number): CallRecordView[] {
    return (
      this.db.prepare(`SELECT * FROM call_records WHERE rowid > ? ORDER BY rowid`).all(mark) as unknown as Row[]
    ).map(viewOf);
  }

  /**
   * What the calls for one purpose ref cost (a conversation turn's id, AI-19): actual micro-units summed
   * over every call, retries and repairs included; null when any call has no known cost.
   */
  costOf(purposeRef: string): number | null {
    const r = this.db
      .prepare(
        `SELECT COALESCE(SUM(actual_micros), 0) AS cost, SUM(actual_micros IS NULL AND outcome = 'ok') AS unknown
           FROM call_records WHERE purpose_ref = ?`,
      )
      .get(purposeRef) as { cost: number; unknown: number | null };
    return r.unknown ? null : r.cost;
  }

  /**
   * The tokens and cost of every call for one purpose ref (a conversation turn, AI-19), retries,
   * failures and regenerations included, so a turn's usage and cost come from the same records.
   */
  usageOf(purposeRef: string): {
    calls: number;
    /** Calls that were sent (or may have been), as opposed to refused before sending. */
    sent: number;
    refused: number;
    inputTokens: number;
    outputTokens: number;
    costMicros: number | null;
  } {
    const r = this.db
      .prepare(
        `SELECT COUNT(*) AS calls, COALESCE(SUM(input_tokens), 0) AS input, COALESCE(SUM(output_tokens), 0) AS output,
           COALESCE(SUM(outcome IN (${refusedOutcomes})), 0) AS refused
           FROM call_records WHERE purpose_ref = ?`,
      )
      .get(purposeRef) as { calls: number; input: number; output: number; refused: number };
    return {
      calls: r.calls,
      sent: r.calls - r.refused,
      refused: r.refused,
      inputTokens: r.input,
      outputTokens: r.output,
      costMicros: this.costOf(purposeRef),
    };
  }

  /** Totals grouped by day, role, model, purpose or user, including pruned days (AI-25). */
  aggregate(f: RecordFilter, by: Grouping): AggregateRow[] {
    const w = where(f);
    const col = groupColumn[by];
    // Pruned days keep empty strings where a record had no model or payer.
    const aggCol = by === "day" ? "day" : `NULLIF(${col}, '')`;
    const agg = where({ ...f, from: f.from?.slice(0, 10), to: f.to?.slice(0, 10) });
    const aggWhere = agg.sql.replace(/\bat\b/g, "day");
    const rows = this.db
      .prepare(
        `SELECT key, SUM(calls) AS calls, SUM(input_tokens) AS input_tokens, SUM(cached_tokens) AS cached_tokens,
           SUM(output_tokens) AS output_tokens, SUM(cost) AS cost FROM (
           SELECT ${col} AS key, COUNT(*) AS calls, COALESCE(SUM(input_tokens), 0) AS input_tokens,
             COALESCE(SUM(cached_tokens), 0) AS cached_tokens, COALESCE(SUM(output_tokens), 0) AS output_tokens,
             COALESCE(SUM(actual_micros), 0) AS cost FROM call_records ${w.sql} GROUP BY key
           UNION ALL
           SELECT ${aggCol} AS key, SUM(calls), SUM(input_tokens), SUM(cached_tokens), SUM(output_tokens),
             SUM(cost_micros) FROM call_aggregates ${aggWhere} GROUP BY key
         ) GROUP BY key ORDER BY key`,
      )
      .all(...w.args, ...agg.args) as {
      key: string | null;
      calls: number;
      input_tokens: number;
      cached_tokens: number;
      output_tokens: number;
      cost: number;
    }[];
    return rows.map((r) => ({
      key: r.key,
      calls: r.calls,
      inputTokens: r.input_tokens,
      cachedTokens: r.cached_tokens,
      outputTokens: r.output_tokens,
      cost: r.cost / MICROS,
    }));
  }

  /** CSV export of matching records (AI-25). Metadata only, like the records themselves. */
  csv(f: RecordFilter): string {
    const w = where(f);
    const rows = (
      this.db.prepare(`SELECT * FROM call_records ${w.sql} ORDER BY rowid`).all(...w.args) as unknown as Row[]
    ).map(viewOf);
    const cols: (keyof CallRecordView)[] = [
      "id",
      "at",
      "role",
      "providerId",
      "adapter",
      "model",
      "purpose",
      "purposeRef",
      "payerUserId",
      "bookId",
      "inputTokens",
      "cachedTokens",
      "outputTokens",
      "reasoningTokens",
      "tokensExact",
      "estimatedCost",
      "actualCost",
      "firstTokenMs",
      "latencyMs",
      "outcome",
      "finishReason",
      "retryOf",
      "fallbackFrom",
      "replayed",
    ];
    const cell = (v: unknown): string => {
      if (v === null || v === undefined) return "";
      const s = String(v);
      // Quote fields with separators, and neutralise spreadsheet formulas.
      const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
      return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
    };
    return [cols.join(","), ...rows.map((r) => cols.map((c) => cell(r[c])).join(","))].join("\r\n") + "\r\n";
  }

  /** Fold records older than the retention into daily totals, then delete them (AI-25). */
  prune(retentionDays = defaultRetentionDays): number {
    const cutoff = new Date(this.clock.now().getTime() - retentionDays * 86_400_000).toISOString();
    return transaction(this.db, () => {
      this.db
        .prepare(
          `INSERT INTO call_aggregates (day, role, model, purpose, payer_user_id, outcome, calls, input_tokens,
             cached_tokens, output_tokens, cost_micros)
           SELECT substr(at, 1, 10), role, COALESCE(model, ''), purpose, COALESCE(payer_user_id, ''), outcome, COUNT(*),
             COALESCE(SUM(input_tokens), 0), COALESCE(SUM(cached_tokens), 0), COALESCE(SUM(output_tokens), 0),
             COALESCE(SUM(actual_micros), 0)
           FROM call_records WHERE at < ? GROUP BY 1, 2, 3, 4, 5, 6
           ON CONFLICT DO UPDATE SET calls = calls + excluded.calls, input_tokens = input_tokens + excluded.input_tokens,
             cached_tokens = cached_tokens + excluded.cached_tokens, output_tokens = output_tokens + excluded.output_tokens,
             cost_micros = cost_micros + excluded.cost_micros`,
        )
        .run(cutoff);
      return Number(this.db.prepare(`DELETE FROM call_records WHERE at < ?`).run(cutoff).changes);
    });
  }
}
