// SPDX-License-Identifier: AGPL-3.0-only
// The context trace tool's printing and snapshot side (BND-43): a per-layer breakdown of an assembly, a
// stable snapshot of it (no timings, no text) and a diff between two snapshots. The admin dry-run route
// and `pnpm evals context` both run the real engine offline, never calling the chat model, and use these.
import type { Assembly, ContextTrace } from "./assemble.ts";

export interface TraceSnapshot {
  recipe: string;
  boundary: { bookId: string; kind: string; point: string | null; units: string[] }[];
  templates: string[];
  budget: ContextTrace["budget"];
  items: { layer: number; kind: string; id: string; handle?: number; range?: string; tokens: number; flags?: string }[];
  droppedForBudget: string[];
  lint: string[];
  degraded: string[];
  inputHash: string;
}

const pt = (p: { seq: number; offset: number } | null | undefined): string | null =>
  p ? `${p.seq}:${p.offset}` : null;

function flagText(f: { forward: boolean; unstarted: boolean; outside: boolean; hindsight: boolean } | null): string {
  if (!f) return "";
  return (["forward", "unstarted", "outside", "hindsight"] as const).filter((k) => f[k]).join(",");
}

export function traceSnapshot(t: ContextTrace): TraceSnapshot {
  return {
    recipe: t.recipe,
    boundary: t.boundary.books.map((b) => ({ bookId: b.bookId, kind: b.kind, point: pt(b.point), units: b.unitIds })),
    templates: t.templates,
    budget: t.budget,
    items: t.layers.flatMap((l) =>
      l.items.map((it) => {
        const from = pt(it.citations[0]?.start);
        const to = pt(it.citations.at(-1)?.end);
        const flags = flagText(it.flags);
        return {
          layer: l.layer,
          kind: it.kind,
          id: it.id,
          ...(it.handle !== undefined ? { handle: it.handle } : {}),
          ...(from && to ? { range: `${from}-${to}` } : {}),
          tokens: it.tokens,
          ...(flags ? { flags } : {}),
        };
      }),
    ),
    droppedForBudget: t.droppedForBudget.map((x) => x.id),
    lint: t.lint.map((x) => `${x.id}:${x.termId}`),
    degraded: t.degraded,
    inputHash: t.inputHash,
  };
}

/** A human-readable per-layer breakdown. */
export function breakdown(a: Assembly): string {
  const t = a.trace;
  const lines: string[] = [];
  const b = t.budget;
  lines.push(`recipe ${t.recipe}, voice ${t.voice.id} (${t.voice.identity}, ${t.voice.stance})`);
  for (const x of t.boundary.books)
    lines.push(
      `boundary ${x.bookId}: ${x.kind}${x.point ? ` at ${pt(x.point)}` : ""}${x.unitIds.length ? ` units ${x.unitIds.join(",")}` : ""} (${x.policy}, ${t.boundary.mode})`,
    );
  lines.push(
    `budget ${b.used}/${b.budget} tokens (${b.tokenizer}): kind ${b.kind} by ${b.kindMethod} -> ${b.kindBudget}; window ${b.window} (${b.windowSource}), recipe cap ${b.recipeCap}, data ${b.dataBudget} from ${b.inBoundsTokens} in bounds${b.userLimit !== null ? `, user ${b.userLimit}` : ""}; fixed ${b.fixed}`,
  );
  if (t.horizon) lines.push(`horizon ${t.horizon.id} removed ${t.horizon.removed}`);
  for (const l of t.layers) {
    const n = l.items.reduce((s, i) => s + i.tokens, 0);
    lines.push(`layer ${l.layer} ${l.name}: ${l.items.length} items, ${n} tokens`);
    for (const it of l.items) {
      const r = it.citations.length ? ` ${pt(it.citations[0]!.start)}-${pt(it.citations.at(-1)!.end)}` : "";
      const f = flagText(it.flags);
      lines.push(
        `  ${it.handle !== undefined ? `[${it.handle}] ` : ""}${it.kind} ${it.id}${r} ${it.tokens}t score ${it.score}${f ? ` (${f})` : ""}${it.sources?.length ? ` via ${it.sources.join("+")}` : ""}`,
      );
    }
  }
  if (t.droppedForBudget.length)
    lines.push(`dropped for budget: ${t.droppedForBudget.map((x) => `${x.id} ${x.tokens}t`).join(", ")}`);
  if (t.lint.length) lines.push(`context lint: ${t.lint.map((x) => `${x.id} (term ${x.termId})`).join(", ")}`);
  if (t.degraded.length) lines.push(`degraded: ${t.degraded.join(", ")}`);
  lines.push(`input ${t.inputHash.slice(0, 16)}, assembled in ${t.ms} ms`);
  return lines.join("\n");
}

/** The full model input, part by part. */
export function dumpInput(a: Assembly): string {
  return a.parts
    .map((p) => `----- ${p.kind}${p.speaker ? ` (${p.speaker})` : ""}${p.cacheable ? " [cacheable]" : ""}\n${p.text}`)
    .join("\n\n");
}

/** What changed between two snapshots, one line per difference (empty when equal). */
export function diffSnapshots(before: TraceSnapshot, after: TraceSnapshot): string[] {
  const out: string[] = [];
  const key = (i: TraceSnapshot["items"][number]): string => `${i.layer}:${i.kind}:${i.range ?? i.id}`;
  const was = new Map(before.items.map((i) => [key(i), i]));
  const now = new Map(after.items.map((i) => [key(i), i]));
  for (const [k, i] of now) {
    const o = was.get(k);
    if (!o) out.push(`+ layer ${i.layer} ${i.kind} ${i.range ?? i.id} (${i.tokens}t)`);
    else if (o.tokens !== i.tokens || o.flags !== i.flags)
      out.push(`~ layer ${i.layer} ${i.kind} ${i.range ?? i.id}: ${o.tokens}t -> ${i.tokens}t`);
  }
  for (const [k, i] of was) if (!now.has(k)) out.push(`- layer ${i.layer} ${i.kind} ${i.range ?? i.id} (${i.tokens}t)`);
  for (const f of ["recipe", "templates", "boundary", "lint", "degraded", "droppedForBudget"] as const)
    if (JSON.stringify(before[f]) !== JSON.stringify(after[f])) out.push(`~ ${f} changed`);
  const bb = before.budget;
  const ab = after.budget;
  if (bb.budget !== ab.budget || bb.kind !== ab.kind || bb.used !== ab.used)
    out.push(`~ budget ${bb.used}/${bb.budget} (${bb.kind}) -> ${ab.used}/${ab.budget} (${ab.kind})`);
  if (out.length === 0 && before.inputHash !== after.inputHash) out.push("~ input text changed");
  return out;
}
