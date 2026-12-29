// SPDX-License-Identifier: AGPL-3.0-only
// The extraction job kind (ingestion §6.3, ING-16 to ING-34, ING-41 to ING-44): one execution of a
// facet's passes over one content version is an extraction run.
//
// Steps, in the order the framework schedules them (ING-28, ING-D2):
// - `reg`  the registry pass, progressive: one step per section (or window), strictly in order;
// - `loc`  each local pass, per section (or window), once the registry has passed that section;
// - `prog` each progressive pass, in reading order, at section ends or every N blocks (D14);
// - `ver`  support verification of the facts a step produced, for types the facet marks (ING-25);
// - `qd`   deterministic quotation detection (no model, so it runs with no extract binding, ING-11);
// - `spk`  speaker assignment for those quotations, then verified (ING-33).
//
// Inputs are assembled here, never by facet code (ING-I2): text with block handles, and the registry,
// earlier snapshots and dependency facts read through the bounded data layer at the step's input
// horizon over the run being built (ING-17, ING-24, ING-I1). Oversized sections are split into ordered,
// overlapping windows sized from the bound model's context length (ING-22).
//
// Materialisation is a delete-then-insert from cached step results, per (run, section) for facts and
// quotations, per (run, step) for snapshots, and the whole registry replayed in order; repeating it
// gives identical rows and needs no model call (ING-41, ING-I6).
import { transaction } from "../db/database.ts";
import type { DatabaseSync } from "node:sqlite";
import { comparePoints, type Block, type Locator, type Point, type TextRange } from "@lore/api";
import type { ProviderLayer } from "../ai/layer.ts";
import type { Role } from "../ai/types.ts";
import { computeBoundary, type Boundary } from "../boundary/core.ts";
import { factServedText } from "../boundary/knowledge.ts";
import { lexicalTerms } from "../boundary/lexical.ts";
import { BoundedData } from "../boundary/layer.ts";
import type { TermContribution, TermEntry } from "../boundary/terms.ts";
import { normaliseTerm, rareWords, tokenize } from "../boundary/terms.ts";
import { wordReference } from "../boundary/reference.ts";
import { notStarted, type TextView } from "../boundary/view.ts";
import type { Clock } from "../determinism.ts";
import type { Logger } from "../log/logger.ts";
import { buildRegistry, type RegistryDecision, type RegistryOp } from "./entities.ts";
import { estimateRun, type PassCost } from "./estimate.ts";
import {
  hashOf,
  JobError,
  type Accepted,
  type JobView,
  type KindHandler,
  type Plan,
  type StepInput,
  type StepPlan,
} from "./jobs.ts";
import type { KnowledgeStore, RunRow } from "./knowledge.ts";
import { detectQuotes, type DetectedQuote } from "./quotes.ts";
import {
  knowledgeUpdateType,
  quotationType,
  type FacetModule,
  type FacetRegistry,
  type KnownByEntry,
  type LatestReads,
  type PassDecl,
} from "./registry.ts";
import type { ExecContext, ExecResult, Executor } from "./runner.ts";
import {
  alikeNames,
  alikeParts,
  alikeSchema,
  askSame,
  itemEnvelope,
  linkAlike,
  Lint,
  markInvalidItems,
  outputSchema,
  requestParts,
  samePairs,
  samePromptVersion,
  validatePass,
  validateRegistry,
  validateSame,
  validateSpeakers,
  validateVerify,
  type Bundle,
  type PassBundle,
  type PassResult,
  type DepFact,
  type PrevSnapshot,
  type RegistryBundle,
  type RegistryEntry,
  type SameBundle,
  type SpeakersBundle,
  type StoredFact,
  type StoredQuote,
  type Verdict,
  type VerifyBundle,
} from "./steps.ts";
import { payloadStrings, toStepBlocks, unitWindows, windows } from "./text.ts";

export const EXTRACT = "extract";

/** Verification is sent in calls of at most this many candidates, so one call's size is bounded. */
const verifyChunk = 40;
/**
 * Output cap for the registry, checks, speakers and passes that set none. A cap costs nothing unless used,
 * and a model that writes at length must not lose a whole answer to it: a check of 40 facts quotes evidence
 * for each, and a registry step names every mention.
 */
const defaultMaxOutput = 12_000;
/**
 * The same-person check reads about 1,000 words at a time (ING-31): a short passage and a direct question
 * found the reveals that the registry pass misses while it lists every name of a chapter.
 */
const sameChars = 6000;
const sameMaxOutput = 4_000;
const sameCost: PassCost["model"] = {
  callsPer100k: 100,
  inputTokensPer100k: 150_000,
  outputTokensPer100k: 0,
  perCall: { inputTokens: 500, outputTokens: 150 },
};
/** The text before a candidate the verifier sees (characters). */
const verifyBeforeChars = 4000;
/** Tokens a call carries beyond its text and context lists: rules, instructions, schema, framing. */
const callAllowanceTokens = 8000;
/** The provider layer's own pricing of input (ai/tokens.ts): at most 3 characters a token, 1.1 margin. */
const layerCharsPerToken = 3;
const layerMargin = 1.1;

interface StepInfo {
  key: string;
  kind: "reg" | "same" | "loc" | "prog" | "ver" | "qd" | "spk";
  pass?: PassDecl;
  sectionId: string;
  blocks: Block[];
  /** Latest point the input may cover. */
  horizon: Point;
  /** Registry steps: the registry as of the window's start. Progressive steps: the previous asOf. */
  before: Point;
  parent?: string;
  deps: string[];
  model: boolean;
  words: number;
  /** A unit-scoped snapshot step: sees only this unit (PassDecl.unitSnapshots). */
  unitId?: string;
}

interface Layout {
  steps: StepInfo[];
  byKey: Map<string, StepInfo>;
  sections: { id: string; lastSeq: number }[];
}

export interface JobOptions {
  facetVersion: string;
  extractionVersion: number;
  model: string | null;
  verifyRole: "extract" | "judge";
  maxChars: number;
  /** Planned without a model binding: only deterministic steps (ING-11). */
  deterministicOnly: boolean;
  [k: string]: unknown;
}

const wordsIn = (b: Block): number => b.text.match(/\S+/g)?.length ?? 0;
const words = (bs: readonly Block[]): number => bs.reduce((n, b) => n + wordsIn(b), 0);
/** The longest window that may add nothing where a snapshot is owed: a page or so of front or end matter. */
const maxEmptyWords = 500;
/**
 * Whether a window reads as a list (a publisher's catalogue, an index the book does not mark as such): many
 * blocks, most of them a line of at most 15 words, and no more running text than a short page. Such a page may
 * add nothing at any length. A dialogue is never one, however short its turns.
 */
export function isList(bs: readonly Block[], dialogues: ReadonlySet<string>): boolean {
  if (bs.length < 20 || bs.some((b) => b.unitId && dialogues.has(b.unitId))) return false;
  const running = bs.filter((b) => wordsIn(b) > 15);
  return running.length < bs.length / 2 && words(running) <= maxEmptyWords;
}
const blockEnd = (b: Block): Point => ({ seq: b.seq, offset: b.text.length });
const before = (v: TextView, b: Block): Point => (b.seq === 0 ? notStarted : v.blockEnd(b.seq - 1));

export interface ExtractionDeps {
  db: DatabaseSync;
  clock: Clock;
  log: Logger;
  view: (bookId: string, version: string) => TextView;
  layer: ProviderLayer;
  facets: FacetRegistry;
  knowledge: KnowledgeStore;
  terms: (view: TextView) => readonly TermEntry[];
  exemptions: (bookId: string) => ReadonlySet<string>;
  contribute: (view: TextView, terms: readonly TermContribution[]) => void;
  prefixDone: (prefixKey: string) => boolean;
  /** Called when a run's readyThrough moves or it completes, for the facet status. */
  progress: (job: JobView, readyThrough: number | null) => void;
}

export class ExtractionKind implements KindHandler {
  readonly kind = EXTRACT;
  private readonly d: ExtractionDeps;
  private readonly layouts = new Map<string, Layout>();

  constructor(d: ExtractionDeps) {
    this.d = d;
  }

  private module(facet: string): FacetModule {
    const m = this.d.facets.get(facet);
    if (!m) throw new JobError("no_binding", `facet ${facet} is not available`);
    return m;
  }

  private lang(bookId: string): string {
    const r = this.d.db.prepare(`SELECT language FROM books WHERE id = ?`).get(bookId) as
      { language: string | null } | undefined;
    return (r?.language ?? "en").split("-")[0]!.toLowerCase();
  }

  // ---- Layout -------------------------------------------------------------------------------------

  private layout(bookId: string, facet: string, version: string, o: JobOptions): Layout {
    const key = `${bookId}\u0000${facet}\u0000${version}\u0000${o.maxChars}\u0000${o.deterministicOnly}`;
    const hit = this.layouts.get(key);
    if (hit) return hit;
    const m = this.module(facet);
    const v = this.d.view(bookId, version);
    const steps: StepInfo[] = [];
    // Knowledge passes read counting sections unless the facet opts in to apparatus (ING-23, B6).
    const inSection = new Map<string, Block[]>(v.sections.map((s) => [s.id, []]));
    for (const b of v.blocks) if (b.text.trim().length > 0) inSection.get(b.sectionId)?.push(b);
    const sections = v.sections
      .filter((s) => s.counts || m.apparatus)
      .map((s) => ({ s, blocks: inSection.get(s.id)! }))
      .filter((x) => x.blocks.length > 0);
    const model = !o.deterministicOnly;
    const regLast = new Map<string, string>();
    let prevReg: string | null = null;
    if (m.registry && model)
      for (const { s, blocks } of sections) {
        windows(blocks, o.maxChars).forEach((w, i) => {
          const key = `reg:${s.id}:${i}`;
          steps.push({
            key,
            kind: "reg",
            sectionId: s.id,
            blocks: w,
            horizon: blockEnd(w[w.length - 1]!),
            before: before(v, w[0]!),
            deps: prevReg ? [prevReg] : [],
            model: true,
            words: words(w),
          });
          prevReg = key;
          regLast.set(s.id, key);
        });
      }
    // The same-person check (ING-31), for facets that serve identity reveals. Each step waits for the one
    // before, so it knows which people are linked already; nothing waits for it.
    if (m.registry && m.sameAsFact && model) {
      let prev: string | null = null;
      for (const { s, blocks } of sections)
        unitWindows(blocks, Math.min(o.maxChars, sameChars)).forEach((w, i) => {
          const key = `same:${s.id}:${i}`;
          steps.push({
            key,
            kind: "same",
            sectionId: s.id,
            blocks: w,
            horizon: blockEnd(w[w.length - 1]!),
            before: notStarted,
            deps: [...(prev ? [prev] : []), regLast.get(s.id)!],
            model: true,
            words: words(w),
          });
          prev = key;
        });
    }
    const verifies = (p: PassDecl): boolean =>
      p.updates?.verify === true || (p.facts ?? []).some((t) => m.factTypes.find((x) => x.type === t)?.verify === true);
    const addVer = (parent: StepInfo, pass: PassDecl): void => {
      if (!verifies(pass)) return;
      steps.push({ ...parent, key: `ver:${parent.key}`, kind: "ver", parent: parent.key, deps: [parent.key] });
    };
    if (model)
      for (const p of m.passes) {
        if (p.kind === "local") {
          const maxChars = p.windowWords ? Math.min(o.maxChars, p.windowWords * 6) : o.maxChars;
          for (const { s, blocks } of sections)
            unitWindows(blocks, maxChars).forEach((w, i) => {
              const info: StepInfo = {
                key: `loc:${p.id}:${s.id}:${i}`,
                kind: "loc",
                pass: p,
                sectionId: s.id,
                blocks: w,
                horizon: blockEnd(blocks[blocks.length - 1]!),
                before: notStarted,
                deps: regLast.has(s.id) ? [regLast.get(s.id)!] : [],
                model: true,
                words: words(w),
              };
              steps.push(info);
              addVer(info, p);
            });
        } else {
          let prev: StepInfo | null = null;
          let i = 0;
          for (const { s, blocks } of sections) {
            for (const w of progressiveChunks(v, blocks, p, o.maxChars)) {
              const info: StepInfo = {
                key: `prog:${p.id}:${i++}`,
                kind: "prog",
                pass: p,
                sectionId: s.id,
                blocks: w,
                horizon: blockEnd(w[w.length - 1]!),
                before: prev ? prev.horizon : notStarted,
                deps: [...(prev ? [prev.key] : []), ...(regLast.has(s.id) ? [regLast.get(s.id)!] : [])],
                model: true,
                words: words(w),
              };
              steps.push(info);
              addVer(info, p);
              prev = info;
            }
          }
        }
      }
    const sectionAt = new Map(sections.flatMap((x) => x.blocks.map((b) => [b.seq, x] as const)));
    // Unit-scoped snapshot steps: each sees one unit only (PassDecl.unitSnapshots).
    if (model)
      for (const p of m.passes) {
        if (!p.unitSnapshots) continue;
        for (const u of v.units) {
          if (!p.unitSnapshots.includes(u.kind)) continue;
          const sec = sectionAt.get(u.startSeq);
          if (!sec) continue;
          const ub = sec.blocks.filter((b) => b.seq >= u.startSeq && b.seq <= u.endSeq);
          if (!ub.length) continue;
          windows(ub, o.maxChars, 0).forEach((w, i) =>
            steps.push({
              key: `unit:${p.id}:${u.id}:${i}`,
              kind: "prog",
              pass: p,
              sectionId: sec.s.id,
              blocks: w,
              horizon: blockEnd(w[w.length - 1]!),
              before: before(v, ub[0]!),
              deps: i ? [`unit:${p.id}:${u.id}:${i - 1}`] : [],
              model: true,
              words: words(w),
              unitId: u.id,
            }),
          );
        }
      }
    // A pass that reads facts of the facet's own passes waits for every step whose facts it could be given
    // (and their verification, since unverified facts are not stored): in its section for `window` reads,
    // anywhere up to its horizon otherwise. So its inputs cannot change between fetch and accept.
    for (const st of steps) {
      const reads = st.pass?.reads ?? [];
      if (!reads.length) continue;
      const wide = new Set(reads.filter((r) => r.scope !== "window" && !st.unitId).map((r) => r.type));
      const near = new Set(reads.map((r) => r.type));
      for (const q of steps) {
        if (q === st || q.unitId || !(q.kind === "loc" || q.kind === "ver" || q.kind === "prog")) continue;
        const makes = q.pass?.facts ?? [];
        // A unit-scoped step also waits for its own pass's steps in the section: they make facts it reads
        // (a pass that states positions and summarises the unit), and they never wait for it, so no cycle.
        const same =
          q.sectionId === st.sectionId && (q.pass !== st.pass || !!st.unitId) && makes.some((f) => near.has(f));
        const earlier = comparePoints(q.horizon, st.horizon) <= 0 && makes.some((f) => wide.has(f));
        // Never the step's own verification, nor a later window of its own pass (that would be a cycle).
        if (q.parent === st.key || (!st.unitId && q.pass === st.pass && comparePoints(q.horizon, st.horizon) >= 0))
          continue;
        if ((same || earlier) && !st.deps.includes(q.key)) st.deps.push(q.key);
      }
    }
    if (m.quotations)
      for (const { s, blocks } of sections) {
        const end = blockEnd(blocks[blocks.length - 1]!);
        steps.push({
          key: `qd:${s.id}`,
          kind: "qd",
          sectionId: s.id,
          blocks,
          horizon: end,
          before: notStarted,
          deps: [],
          model: false,
          words: 0,
        });
        if (model)
          steps.push({
            key: `spk:${s.id}`,
            kind: "spk",
            sectionId: s.id,
            blocks,
            horizon: end,
            before: notStarted,
            deps: [`qd:${s.id}`, ...(regLast.has(s.id) ? [regLast.get(s.id)!] : [])],
            model: true,
            words: words(blocks),
          });
      }
    // A pass with knowledge updates reads the facts of every local step up to its own section, once checked.
    const order = new Map(sections.map(({ s }, i) => [s.id, i]));
    for (const st of steps) {
      if (st.kind !== "prog" || !st.pass?.updates) continue;
      const upTo = order.get(st.sectionId)!;
      for (const x of steps)
        if ((x.kind === "loc" || (x.kind === "ver" && x.parent?.startsWith("loc:"))) && order.get(x.sectionId)! <= upTo)
          st.deps.push(x.key);
    }
    const layout: Layout = {
      steps,
      byKey: new Map(steps.map((s) => [s.key, s])),
      sections: sections.map(({ s, blocks }) => ({ id: s.id, lastSeq: blocks[blocks.length - 1]!.seq })),
    };
    if (this.layouts.size > 16) this.layouts.delete(this.layouts.keys().next().value!);
    this.layouts.set(key, layout);
    return layout;
  }

  private layoutOf(job: JobView): Layout {
    return this.layout(job.bookId, job.facet, job.contentVersion, job.options as JobOptions);
  }

  /** Counting block ids from the start of the book to `p`: what a step's inputs can depend on. */
  private prefixIds(v: TextView, p: Point): string {
    // Unit membership counts: a step's inputs carry each block's unit, so a unit-only edit is a cache miss
    // and the plan must not predict a hit for it.
    return hashOf(
      v.blocks.filter((b) => b.seq <= p.seq && v.counts(b.seq)).map((b) => (b.unitId ? `${b.id}@${b.unitId}` : b.id)),
    );
  }

  // ---- Plan ---------------------------------------------------------------------------------------

  plan(req: { bookId: string; facet: string; contentVersion: string; options: Record<string, unknown> }): Plan {
    const m = this.module(req.facet);
    const extract = this.d.layer.available("extract");
    const deterministicOnly = !extract.ok;
    if (deterministicOnly && !m.quotations) throw new JobError("no_binding", "no extraction provider");
    const ctx = extract.ok ? this.d.layer.capabilities("extract").contextWindow : 0;
    const judgeCtx = this.d.layer.available("judge").ok ? this.d.layer.capabilities("judge").contextWindow : ctx;
    const o: JobOptions = {
      facetVersion: m.version,
      extractionVersion: m.extractionVersion,
      model: extract.ok ? this.d.layer.capabilities("extract").id : null,
      verifyRole: this.d.layer.available("judge").ok ? "judge" : "extract",
      // About two fifths of the context for the text, at roughly four characters a token (ING-22).
      maxChars: Math.max(1_000, Math.floor(ctx * 1.6)),
      deterministicOnly,
    };
    Object.assign(req.options, o);
    const v = this.d.view(req.bookId, req.contentVersion);
    const layout = this.layout(req.bookId, req.facet, req.contentVersion, o);
    // Sequential steps (registry, progressive) are cached only while everything before them is; local
    // steps also need the registry up to their section cached.
    const steps: StepPlan[] = [];
    const cached = new Set<string>();
    const passCost = new Map<string, PassCost>();
    // Characters of counting text up to and including each block, for the context-list bound below.
    const upTo = new Float64Array(v.blocks.length);
    v.blocks.forEach((b, i) => (upTo[i] = (i ? upTo[i - 1]! : 0) + (v.counts(b.seq) ? b.text.length : 0)));
    const countingChars = (p: Point): number => (p.seq < 0 ? 0 : upTo[Math.min(p.seq, v.blocks.length - 1)]!);
    const cost = (s: StepInfo): PassCost => {
      const name =
        s.kind === "reg"
          ? "registry"
          : s.kind === "same"
            ? "same-person"
            : s.kind === "spk"
              ? "speakers"
              : s.kind === "ver"
                ? `verify:${s.pass!.id}`
                : s.pass!.id;
      let c = passCost.get(name);
      if (!c) {
        const model =
          s.kind === "reg"
            ? m.registry!.cost
            : s.kind === "same"
              ? sameCost
              : s.kind === "spk"
                ? m.quotations!.cost
                : s.kind === "ver"
                  ? (s.pass!.verifyCost ?? verifyCost(s.pass!.cost))
                  : s.pass!.cost;
        c = { pass: name, role: s.kind === "ver" ? o.verifyRole : "extract", steps: 0, words: 0, model };
        passCost.set(name, c);
      }
      // The step's largest call, priced as the provider layer will price its worst case. The registry,
      // snapshots and facts it carries are not known at plan time, but they come from the text up to
      // the step's horizon, so that text bounds them; a regeneration adds the previous answer. No call
      // can exceed the model's context window (the layer refuses it), so that caps the bound.
      const out =
        s.kind === "loc" || s.kind === "prog"
          ? (s.pass!.maxOutputTokens ?? defaultMaxOutput)
          : s.kind === "same"
            ? sameMaxOutput
            : defaultMaxOutput;
      const chars = s.blocks.reduce((n, b) => n + b.text.length + 8, 0);
      const window = s.kind === "ver" ? judgeCtx : ctx;
      const input = Math.min(
        window,
        s.kind === "ver"
          ? Math.ceil(((chars + verifyBeforeChars + verifyChunk * 1200) / layerCharsPerToken) * layerMargin) + 1000
          : Math.ceil(
              ((chars * (s.kind === "spk" ? 2 : 1) + countingChars(s.horizon)) / layerCharsPerToken) * layerMargin,
            ) +
              callAllowanceTokens +
              2 * out,
      );
      if (!c.maxCall || input > c.maxCall.inputTokens) c.maxCall = { inputTokens: input, outputTokens: out };
      return c;
    };
    for (const s of layout.steps) {
      const prefixKey = hashOf([
        req.facet,
        m.version,
        m.extractionVersion,
        s.key.replace(/:[^:]*$/, ""),
        s.kind,
        s.kind === "same"
          ? samePromptVersion
          : (s.pass?.promptVersion ?? m.registry?.promptVersion ?? m.quotations?.promptVersion ?? ""),
        o.model,
        o.verifyRole,
        this.prefixIds(v, s.horizon),
        s.blocks.map((b) => (b.unitId ? `${b.id}@${b.unitId}` : b.id)),
      ]);
      steps.push({ key: s.key, deps: s.deps, model: s.model, prefixKey });
      const depsCached = s.deps.every((d) => cached.has(d));
      if (s.model && depsCached && this.d.prefixDone(prefixKey)) cached.add(s.key);
      else if (!s.model && depsCached) cached.add(s.key);
      else if (s.model) {
        const c = cost(s);
        c.steps++;
        c.words += s.words;
      }
    }
    const modelSteps = layout.steps.filter((s) => s.model).length;
    const estimate = estimateRun(this.d.layer, [...passCost.values()], {
      steps: steps.length,
      modelSteps,
      cachedSteps: layout.steps.filter((s) => s.model && cached.has(s.key)).length,
      concurrency: 4,
    });
    const roles: Role[] = deterministicOnly
      ? []
      : o.verifyRole === "judge" && layout.steps.some((s) => s.kind === "ver")
        ? ["extract", "judge"]
        : ["extract"];
    return { steps, estimate, roles };
  }

  started(job: JobView): string {
    const o = job.options as JobOptions;
    const id = `run_${job.id}`;
    this.d.db
      .prepare(
        `INSERT INTO extraction_runs (id, book_id, facet, content_version, facet_version, extraction_version, bindings, state, active, job_id, started_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'building', 0, ?, ?)`,
      )
      .run(
        id,
        job.bookId,
        job.facet,
        job.contentVersion,
        o.facetVersion,
        o.extractionVersion,
        JSON.stringify(job.pinnedBindings),
        job.id,
        this.d.clock.now().toISOString(),
      );
    return id;
  }

  /** A facet that depends on another waits until that facet is ready for the same text (ING-21). */
  ready(job: JobView): boolean {
    for (const dep of this.module(job.facet).dependsOn ?? []) {
      const r = this.d.knowledge.activeRun(job.bookId, dep);
      if (!r || r.content_version !== job.contentVersion || r.state !== "complete") return false;
    }
    return true;
  }

  // ---- Inputs -------------------------------------------------------------------------------------

  private run(job: JobView): RunRow {
    const r = job.runId ? this.d.knowledge.run(job.runId) : undefined;
    if (!r) throw new JobError("lease_lost", "the job has no extraction run");
    return r;
  }

  /** A minted boundary at a point of the run's version: the internal boundary for input assembly (ING-24). */
  private boundaryAt(v: TextView, p: Point): Boundary {
    return computeBoundary({
      userId: "ingestion",
      mode: "follow",
      now: this.d.clock.now(),
      scope: "book",
      members: [
        {
          view: v,
          policy: "progressive",
          frontier: p,
          position: null,
          storedRange: null,
          hint: null,
          reachedUnits: [],
          toleranceChars: 0,
        },
      ],
    });
  }

  private layerFor(run: RunRow, m: FacetModule): BoundedData {
    return new BoundedData({
      view: (b, ver) => this.d.view(b, ver),
      knowledge: this.d.knowledge.runSource(run, m.dependsOn ?? []),
      terms: () => [],
      exemptions: () => new Set(),
      reveals: () => [],
    });
  }

  private registryAt(layer: BoundedData, b: Boundary, m: FacetModule): RegistryEntry[] {
    const kinds = m.entityKinds.map((k) => k.kind);
    const ents = layer.entities(b, { kinds });
    const aliases = layer.aliases(
      b,
      ents.map((e) => e.item.id),
    );
    return ents
      .map((e) => ({ ...e.item, firstSeen: e.stamp }))
      .sort((a, c) => comparePoints(a.firstSeen, c.firstSeen) || a.id.localeCompare(c.id))
      .map((e, i) => ({
        h: `e${i + 1}`,
        id: e.id,
        kind: e.kind,
        name: e.name,
        aliases: aliases
          .filter((a) => a.item.entityId === e.id)
          .map((a) => a.item.text)
          .sort(),
        firstSeen: e.firstSeen,
      }));
  }

  /**
   * Earlier facts a knowledge-update step may name (`PassDecl.updates`): checked facts of the declared
   * types from local steps up to this step's section, learned by its horizon, about entities its text
   * names; the most recent `max`, by handle in reading order, with names as of the horizon.
   */
  private updatable(
    job: JobView,
    s: StepInfo,
    layer: BoundedData,
    at: Boundary,
    m: FacetModule,
    u: NonNullable<PassDecl["updates"]>,
  ): NonNullable<PassBundle["updatable"]> {
    const layout = this.layoutOf(job);
    const ents = layer.entities(at, { kinds: m.entityKinds.map((k) => k.kind) });
    const names = new Map(ents.map((e) => [e.item.id, e.item.name]));
    const aliases = layer.aliases(
      at,
      ents.map((e) => e.item.id),
    );
    const text = ` ${normaliseTerm(s.blocks.map((b) => b.text).join(" "))} `;
    const named = new Set(
      [
        ...ents.map((e) => [e.item.id, e.item.name] as const),
        ...aliases.map((a) => [a.item.entityId, a.item.text] as const),
      ]
        .filter(([, n]) => normaliseTerm(n) && text.includes(` ${normaliseTerm(n)} `))
        .map(([id]) => id),
    );
    const found: StoredFact[] = [];
    for (const key of s.deps) {
      const st = layout.byKey.get(key);
      if (st?.kind !== "loc") continue;
      const r = this.storedOf(job, key) as PassResult | undefined;
      const ver = layout.byKey.has(`ver:${key}`)
        ? (this.storedOf(job, `ver:${key}`) as StoredVerdicts | undefined)
        : undefined;
      for (const raw of r?.facts ?? []) {
        const f = applyVerdicts(raw, ver);
        if (!f || !u.types.includes(f.type)) continue;
        if (comparePoints(f.learnedPoint, s.horizon) > 0 || !f.entities.some((e) => named.has(e))) continue;
        found.push(f);
      }
    }
    const picked = [...new Map(found.map((f) => [f.id, f])).values()]
      .sort((a, b) => comparePoints(b.learnedPoint, a.learnedPoint))
      .slice(0, u.max ?? 30)
      .sort((a, b) => comparePoints(a.learnedPoint, b.learnedPoint) || a.id.localeCompare(b.id));
    return picked.map((f, i) => {
      const t = m.statement?.({ type: f.type, payload: (f.payload ?? {}) as Record<string, unknown> }) ?? null;
      const template = t ?? factServedText(f.payload);
      return {
        k: `k${i + 1}`,
        id: f.id,
        type: f.type,
        statement: template.replace(/\{\{([^{}]+)\}\}/gu, (_, id: string) => names.get(id) ?? "someone"),
        template,
        modes: m.factTypes.find((x) => x.type === f.type)?.knownByModes ?? [],
        learnedPoint: f.learnedPoint,
      };
    });
  }

  private bundle(job: JobView, s: StepInfo): Bundle {
    const m = this.module(job.facet);
    const o = job.options as JobOptions;
    const run = this.run(job);
    const v = this.d.view(job.bookId, job.contentVersion);
    const layer = this.layerFor(run, m);
    const base = {
      v: 1 as const,
      step: s.key,
      bookId: job.bookId,
      facet: m.id,
      facetVersion: m.version,
      model: o.model,
      role: "extract" as const,
      horizon: s.horizon,
      lang: this.lang(job.bookId),
    };
    const blocks = toStepBlocks(s.blocks);
    switch (s.kind) {
      case "reg": {
        const b: RegistryBundle = {
          ...base,
          kind: "registry",
          promptVersion: m.registry!.promptVersion,
          instructions: m.registry!.instructions,
          blocks,
          registry: this.registryAt(layer, this.boundaryAt(v, s.before), m),
          entityKinds: m.entityKinds.map((k) => ({
            kind: k.kind,
            description: k.description,
            ...(k.payloadSchema ? { payloadSchema: k.payloadSchema } : {}),
            ...(k.people ? { people: true } : {}),
          })),
        };
        return b;
      }
      case "same": {
        const people = new Set(m.entityKinds.filter((k) => k.people).map((k) => k.kind));
        const at = this.boundaryAt(v, s.horizon);
        const ents = this.registryAt(layer, at, m).filter((e) => people.has(e.kind));
        const aliases = layer.aliases(
          at,
          ents.map((e) => e.id),
        );
        const known = ents.map((e) => ({
          id: e.id,
          firstSeen: e.firstSeen,
          names: [
            { text: e.name, learned: e.firstSeen },
            ...aliases
              .filter((a) => a.item.entityId === e.id)
              .map((a) => ({ text: a.item.text, learned: a.stamp }))
              .sort((a, c) => comparePoints(a.learned, c.learned) || a.text.localeCompare(c.text)),
          ],
        }));
        const linked = this.linkedBefore(job, s);
        const claimed = this.claimedIn(job, s);
        const key = (a: string, c: string): string => [a, c].sort().join("\u0000");
        const b: SameBundle = {
          ...base,
          kind: "same",
          promptVersion: samePromptVersion,
          blocks,
          pairs: samePairs(
            known,
            blocks,
            (a, c) => linked.has(key(a, c)),
            (a, c) => claimed.has(key(a, c)),
          ),
        };
        return b;
      }
      case "loc":
      case "prog": {
        const p = s.pass!;
        const at = this.boundaryAt(v, s.horizon);
        // A unit-scoped step sees its unit and nothing else: no registry, no earlier snapshots.
        const registry = s.unitId ? [] : this.registryAt(layer, at, m);
        const snapshots: PrevSnapshot[] = [];
        // An oversized unit is summarised window by window: each window starts from the one before it in
        // the same unit, so the last summary covers the whole unit (it is the one the layer serves).
        const unitStep = s.unitId ? /^(unit:.*:)(\d+)$/.exec(s.key) : null;
        if (unitStep && Number(unitStep[2]) > 0) {
          const prev = this.storedOf(job, `${unitStep[1]}${Number(unitStep[2]) - 1}`) as PassResult | undefined;
          for (const x of prev?.snapshots ?? [])
            snapshots.push({ kind: x.kind, subject: "book", asOf: x.asOfPoint, text: x.text });
        }
        if (s.kind === "prog" && !s.unitId && (p.snapshots ?? []).length) {
          const prev = this.boundaryAt(v, s.before);
          // Earlier snapshots about the book and about the entities this step's text names (by name or
          // alias): an entity not in this text keeps its snapshot unchanged, so it need not be sent.
          const text = ` ${normaliseTerm(s.blocks.map((x) => x.text).join(" "))} `;
          const named = registry.filter((e) =>
            [e.name, ...e.aliases].some((n) => normaliseTerm(n) && text.includes(` ${normaliseTerm(n)} `)),
          );
          const subjects = ["book", ...named.map((e) => e.id)];
          for (const kind of p.snapshots ?? [])
            for (const subj of subjects)
              for (const x of layer.snapshot(prev, kind, subj))
                snapshots.push({
                  kind,
                  subject: subj === "book" ? "book" : (registry.find((e) => e.id === subj)?.h ?? subj),
                  asOf: x.stamp,
                  text: x.item.text,
                });
        }
        const facts = (m.dependsOn ?? []).length
          ? layer
              .factPayloads(at)
              .filter((f) => (m.dependsOn ?? []).includes(f.item.facet))
              .map((f) => ({
                facet: f.item.facet,
                type: f.item.type,
                payload: f.item.payload,
                learnedAt: f.stamp,
              }))
          : [];
        facts.push(...this.ownFacts(v, layer, at, m, s));
        const b: PassBundle = {
          ...base,
          kind: s.kind === "loc" ? "local" : "progressive",
          pass: p.id,
          promptVersion: p.promptVersion,
          instructions: p.instructions,
          blocks,
          registry,
          snapshots,
          facts,
          factTypes: (s.unitId ? [] : (p.facts ?? [])).map((t) => {
            const d = m.factTypes.find((x) => x.type === t)!;
            return {
              type: t,
              description: d.description,
              schema: d.schema,
              storyTime: d.storyTime === true,
              knownBy: d.knownBy === true,
              ...(d.knownByModes?.length ? { knownByModes: d.knownByModes } : {}),
              ...(d.common ? { common: true } : {}),
              ...(d.entityFields?.length ? { entityFields: d.entityFields } : {}),
            };
          }),
          snapshotKinds: (p.snapshots ?? []).map((k) => ({
            kind: k,
            description: m.snapshotKinds?.find((x) => x.kind === k)?.description ?? k,
            ...(m.snapshotKinds?.find((x) => x.kind === k)?.subjects
              ? { subjects: m.snapshotKinds.find((x) => x.kind === k)!.subjects! }
              : {}),
          })),
          ...(p.snapshotRequired ? { snapshotRequired: true } : {}),
          // A pass whose facts link facts can link items of its own answer by key (PassBundle.answerKeys).
          ...(!s.unitId && (p.facts ?? []).some((t) => m.factTypes.find((x) => x.type === t)?.factRefs?.length)
            ? { answerKeys: true }
            : {}),
          maxOutputTokens: p.maxOutputTokens ?? defaultMaxOutput,
          ...(p.updates
            ? {
                updatable: this.updatable(job, s, layer, at, m, p.updates),
                updates: { type: knowledgeUpdateType(m.id), verify: p.updates.verify === true },
              }
            : {}),
        };
        return b;
      }
      case "spk": {
        const quotes = this.storedOf(job, `qd:${s.sectionId}`) as DetectedQuote[] | undefined;
        const b: SpeakersBundle = {
          ...base,
          kind: "speakers",
          promptVersion: m.quotations!.promptVersion,
          blocks,
          registry: this.registryAt(layer, this.boundaryAt(v, s.horizon), m).filter((e) =>
            m.quotations!.speakerKinds.includes(e.kind),
          ),
          quotes: (quotes ?? []).map((q) => ({ q: q.q, text: q.text })),
        };
        return b;
      }
      case "ver": {
        const parent = this.storedOf(job, s.parent!) as PassResult | undefined;
        const seqOf = (l: Locator): number => v.blocks.find((x) => x.id === l.blockId)!.seq;
        const textOf = (c: TextRange): string => {
          const blk = v.blocks.find((x) => x.id === c.start.blockId)!;
          return blk.text.slice(c.start.offset, c.end.blockId === c.start.blockId ? c.end.offset : undefined);
        };
        // The verifier reads the window the extractor read, and the section's text just before it for
        // context (D28). Citations inside the window are shown by block handle so evidence can quote them.
        const sec = s.blocks[0]!.sectionId;
        const firstSeq = s.blocks[0]!.seq;
        const lastSeq = s.blocks[s.blocks.length - 1]!.seq;
        const before = v.blocks
          .filter((x) => x.sectionId === sec && x.seq < firstSeq && v.counts(x.seq))
          .map((x) => x.text)
          .join("\n")
          .slice(-verifyBeforeChars);
        const handleOf = new Map(blocks.map((x) => [x.blockId, x.h]));
        const citedText = (c: TextRange): string => {
          const h = handleOf.get(c.start.blockId);
          const inWindow = h && seqOf(c.start) >= firstSeq && seqOf(c.end) <= lastSeq;
          return `${inWindow ? `[${h}]` : "(earlier)"} ${textOf(c)}`;
        };
        // Names as the reader knows them at a point (FIC-D3): never a name learned later.
        const namesAt = (p: Point): ((id: string) => string) => {
          const b = this.boundaryAt(v, p);
          const ents = new Map(layer.entities(b).map((e) => [e.item.id, e.item.name]));
          return (id) => ents.get(id) ?? "someone";
        };
        const fill = (t: string, name: (id: string) => string): string =>
          t.replace(/\{\{([^{}]+)\}\}/gu, (_, id: string) => name(id));
        const statementOf = (f: StoredFact, name: (id: string) => string): string => {
          if (f.type === knowledgeUpdateType(m.id)) {
            // A knowledge update: who learns which earlier fact, or that it became common knowledge.
            const p = (f.payload ?? {}) as { entityIds?: string[]; mode?: string; public?: boolean; about?: string };
            const about = fill(p.about ?? "", name);
            const who = (p.entityIds ?? []).map(name).join(", ");
            return [
              who && `${who} learns this here${p.mode ? ` (${p.mode})` : ""}: ${about}`,
              p.public && `This becomes common knowledge in the story's world here: ${about}`,
            ]
              .filter(Boolean)
              .join(" ");
          }
          const t = m.statement?.({ type: f.type, payload: (f.payload ?? {}) as Record<string, unknown> });
          return t ? fill(t, name) : JSON.stringify(readableIds(f.payload, linkedText));
        };
        // Linked facts by what they say and no internal ids, for payloads without a typed statement (M21).
        const linkedText = new Map<string, string>();
        for (const f of layer.factPayloads(this.boundaryAt(v, s.horizon), { facet: m.id }))
          linkedText.set(f.item.id, describeLinked(f.item.payload));
        // Items of the same answer that a candidate names (PassBundle.answerKeys).
        for (const f of parent?.facts ?? []) linkedText.set(f.id, describeLinked(f.payload));
        // The fact's entities by name and kind as known at a point (M21), never a name learned later.
        const entitiesAt = (ids: readonly string[], p: Point): string[] => {
          const known = this.registryAt(layer, this.boundaryAt(v, p), m);
          return ids.map((id) => {
            const e = known.find((x) => x.id === id);
            return e ? `${e.name} (${e.kind})` : "an entity not yet named";
          });
        };
        const candidates: VerifyBundle["candidates"] = [];
        (parent?.facts ?? [])
          .filter((f) => f.verify)
          .forEach((f, i) => {
            const cites = f.citations.filter(
              (c) => comparePoints({ seq: seqOf(c.end), offset: c.end.offset }, f.learnedPoint) <= 0,
            );
            const name = namesAt(f.learnedPoint);
            const stmt = statementOf(f, name);
            candidates.push({
              id: `f${i + 1}`,
              type: f.type,
              statement: stmt,
              entities: entitiesAt(f.entities, f.learnedPoint),
              cited: cites.map(citedText),
            });
            // Who knows it and whether it is common knowledge are claims too, each checked at its own
            // point with its own citation (data model §5). Derived entries are rules, not claims.
            (f.knownBy ?? []).forEach((k, j) => {
              if (!k.citation) return;
              const at = { seq: seqOf(k.learnedAt), offset: k.learnedAt.offset };
              const point = comparePoints(at, f.learnedPoint) < 0 ? f.learnedPoint : at;
              const who = namesAt(point);
              candidates.push({
                id: `f${i + 1}k${j + 1}`,
                type: `${f.type} (who knows)`,
                entities: entitiesAt([...new Set([...f.entities, k.entityId])], point),
                statement: `${who(k.entityId)} knows this${k.mode ? ` (${k.mode})` : ""}: ${stmt}`,
                cited: [...cites.map(citedText), citedText(k.citation)],
              });
            });
            if (f.common)
              candidates.push({
                id: `f${i + 1}c`,
                type: `${f.type} (common knowledge)`,
                entities: entitiesAt(f.entities, f.learnedPoint),
                statement: `This is common knowledge in the story's world: ${stmt}`,
                cited: cites.map(citedText),
              });
          });
        const b: VerifyBundle = {
          ...base,
          kind: "verify",
          role: o.verifyRole,
          promptVersion: `verify-4:${s.pass!.promptVersion}`,
          blocks,
          before,
          candidates,
        };
        return b;
      }
      case "qd":
        throw new Error("quotation detection has no bundle");
    }
  }

  /**
   * Pairs of people the same-person steps before this one linked. Read from their stored results, so the
   * input is the same at fetch and at accept whatever else has finished since.
   */
  private linkedBefore(job: JobView, s: StepInfo): Set<string> {
    const root = this.mergeMap(job.bookId, job.facet);
    const out = new Set<string>();
    const steps = this.layoutOf(job).steps;
    for (const x of steps.slice(0, steps.indexOf(s))) {
      if (x.kind !== "same") continue;
      const r = this.storedOf(job, x.key) as { ops: RegistryOp[] } | undefined;
      for (const op of r?.ops ?? []) if (op.op === "same-as") out.add([root(op.a), root(op.b)].sort().join("\u0000"));
    }
    return out;
  }

  /**
   * Pairs the registry pass said are revealed as one inside this step's text. That pass reads a whole
   * chapter for names and can point at the wrong person, so its word is a question to ask, not a link.
   */
  private claimedIn(job: JobView, s: StepInfo): Set<string> {
    const root = this.mergeMap(job.bookId, job.facet);
    const here = new Set(s.blocks.map((b) => b.id));
    const out = new Set<string>();
    for (const x of this.layoutOf(job).steps) {
      if (x.kind !== "reg" || x.sectionId !== s.sectionId) continue;
      const r = this.storedOf(job, x.key) as { ops: RegistryOp[] } | undefined;
      for (const op of r?.ops ?? [])
        if (op.op === "same-as" && here.has(op.at.start.blockId))
          out.add([root(op.a), root(op.b)].sort().join("\u0000"));
    }
    return out;
  }

  /** Facts of the facet's own earlier passes that a pass reads (PassDecl.reads), with handles to cite. */
  private ownFacts(v: TextView, layer: BoundedData, at: Boundary, m: FacetModule, s: StepInfo): DepFact[] {
    const reads = s.pass?.reads ?? [];
    if (!reads.length) return [];
    const scope = new Map(reads.map((r) => [r.type, r.scope]));
    const first = s.blocks[0]!.seq;
    const last = s.blocks[s.blocks.length - 1]!.seq;
    const own = layer
      .factPayloads(at, { facet: m.id, types: [...scope.keys()] })
      .filter((f) => {
        // A unit-scoped step reads only facts resting wholly inside its unit, up to its horizon: a fact
        // with any support elsewhere (a premise in a skipped unit) would carry that into the unit's summary,
        // and the summary's own citations could not show it.
        if (s.unitId) {
          const u = v.unit(s.unitId)!;
          return f.citations.every(
            (c) => c.start.seq >= u.startSeq && c.end.seq <= u.endSeq && comparePoints(c.end, s.horizon) <= 0,
          );
        }
        const sc = scope.get(f.item.type);
        if (sc === "window") return f.citations.some((c) => c.start.seq <= last && c.end.seq >= first);
        if (sc === "new") return comparePoints(f.stamp, s.before) > 0;
        return true;
      })
      .sort((a, c) => comparePoints(a.stamp, c.stamp) || a.item.id.localeCompare(c.item.id));
    const words = new Set(s.blocks.flatMap((b) => lexicalTerms(b.text)));
    return reads
      .reduce((all, r) => (r.scope === "latest" ? latestOnly(all, r, m, words) : all), own)
      .map((f, i) => ({
        facet: f.item.facet,
        type: f.item.type,
        payload: f.item.payload,
        learnedAt: f.stamp,
        h: `f${i + 1}`,
        id: f.item.id,
        support: f.citations.map((c) => ({
          range: {
            start: { blockId: v.blocks[c.start.seq]!.id, offset: c.start.offset },
            end: { blockId: v.blocks[c.end.seq]!.id, offset: c.end.offset },
          },
          endPoint: c.end,
        })),
      }));
  }

  /**
   * Whether a step that owes a snapshot may answer with nothing, as a model rightly does for a title page or a
   * publisher's note. Only a short window or a list, where no pass of the facet found any fact. Never the last window of
   * a book that has no snapshot yet, so a run without any still fails; and never one window of several in a
   * unit, whose summaries each start from the one before.
   */
  private mayAddNothing(job: JobView, m: FacetModule, key: string, b: PassBundle): boolean {
    const layout = this.layoutOf(job);
    const s = layout.byKey.get(key)!;
    const v = this.d.view(job.bookId, job.contentVersion);
    const dialogues = new Set(v.units.filter((u) => u.kind === "dialogue").map((u) => u.id));
    if (s.words > maxEmptyWords && !isList(s.blocks, dialogues)) return false;
    const siblings = layout.steps.filter((x) => x.kind === "prog" && x.pass === s.pass && x.unitId === s.unitId);
    if (s.unitId ? siblings.length > 1 : siblings.at(-1) === s && !b.snapshots.some((x) => x.subject === "book"))
      return false;
    const first = s.blocks[0]!.seq;
    const last = s.blocks[s.blocks.length - 1]!.seq;
    return !this.layerFor(this.run(job), m)
      .factPayloads(this.boundaryAt(v, s.horizon), { facet: m.id })
      .some((f) => f.citations.some((c) => c.start.seq <= last && c.end.seq >= first));
  }

  private storedOf(job: JobView, key: string): unknown {
    const r = this.d.db
      .prepare(
        `SELECT r.result FROM job_steps s JOIN step_results r ON r.inputs_hash = s.inputs_hash
         WHERE s.job_id = ? AND s.step_key = ? AND s.state = 'done'`,
      )
      .get(job.id, key) as { result: string } | undefined;
    return r ? (JSON.parse(r.result) as unknown) : undefined;
  }

  private stored(job: JobView): Map<string, unknown> {
    const rows = this.d.db
      .prepare(
        `SELECT s.step_key, r.result FROM job_steps s JOIN step_results r ON r.inputs_hash = s.inputs_hash
         WHERE s.job_id = ? AND s.state = 'done' ORDER BY s.ordinal`,
      )
      .all(job.id) as { step_key: string; result: string }[];
    return new Map(rows.map((r) => [r.step_key, JSON.parse(r.result) as unknown]));
  }

  input(job: JobView, key: string): StepInput {
    const s = this.layoutOf(job).byKey.get(key);
    if (!s) throw new JobError("not_found", `no step ${key}`);
    if (s.kind === "qd") {
      const blocks = toStepBlocks(s.blocks);
      return { hash: hashOf(["qd-1", job.facet, this.lang(job.bookId), blocks]), compute: () => detectQuotes(blocks) };
    }
    const b = this.bundle(job, s);
    // Fewer than two people to compare: there is nothing to ask a model.
    if (b.kind === "same" && b.pairs.length === 0)
      return { hash: hashOf(b), compute: () => ({ ops: [], rejected: [] }) };
    return { hash: hashOf(b), bundle: b };
  }

  // ---- Accept -------------------------------------------------------------------------------------

  private lint(job: JobView): Lint {
    const v = this.d.view(job.bookId, job.contentVersion);
    return new Lint(this.d.terms(v), this.d.exemptions(job.bookId));
  }

  private event(job: JobView, step: string, item: string, kind: string, rule: string, detail: string): void {
    this.d.db
      .prepare(
        `INSERT INTO ingestion_events (book_id, job_id, run_id, step_key, item, kind, rule, detail, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(job.bookId, job.id, job.runId, step, item, kind, rule, detail, this.d.clock.now().toISOString());
  }

  accept(job: JobView, key: string, bundle: unknown, raw: unknown, final: boolean): Accepted {
    const m = this.module(job.facet);
    const b = bundle as Bundle;
    const share = m.rejectShare ?? 0.5;
    const finish = (o: {
      status: string;
      stored: unknown;
      rejected: { item: string; rule: string; detail: string }[];
      hint: string[];
      message?: string;
    }): Accepted => {
      if (o.status === "regenerate") {
        if (b.kind !== "speakers" && !(b.kind === "registry" && alikeNames(o.hint).length))
          for (const h of o.hint) this.event(job, key, "", "lint-hit", "terms", h);
        return { status: "regenerate", hint: o.hint };
      }
      for (const r of o.rejected) this.event(job, key, r.item, "rejected", r.rule, r.detail);
      if (o.status === "invalid") return { status: "invalid", message: o.message ?? "rejected" };
      return { status: "accepted", stored: o.stored, summary: { rejected: o.rejected.length } };
    };
    switch (b.kind) {
      case "registry":
        return finish(validateRegistry(b, raw, { lint: this.lint(job), final, rejectShare: share }));
      case "same":
        return finish(validateSame(b, raw));
      case "local":
      case "progressive":
        return finish(
          validatePass(b, raw, {
            lint: this.lint(job),
            final,
            rejectShare: share,
            composite: new Set(m.factTypes.filter((t) => t.composite).map((t) => t.type)),
            verify: new Set(m.factTypes.filter((t) => t.verify).map((t) => t.type)),
            factRefs: new Map(m.factTypes.filter((t) => t.factRefs).map((t) => [t.type, t.factRefs!])),
            refTypes: new Map(m.factTypes.filter((t) => t.refTypes).map((t) => [t.type, t.refTypes!])),
            quoteFields: new Map(m.factTypes.filter((t) => t.quoteFields).map((t) => [t.type, t.quoteFields!])),
            ...(m.check ? { check: m.check } : {}),
            mayAddNothing: b.snapshotRequired === true && this.mayAddNothing(job, m, key, b),
          }),
        );
      case "speakers": {
        const quotes = (this.storedOf(job, key.replace(/^spk:/, "qd:")) as DetectedQuote[] | undefined) ?? [];
        return finish(validateSpeakers(b, quotes, raw, { final }));
      }
      case "verify": {
        const verdicts = validateVerify(b, raw);
        const parent = this.storedOf(job, this.layoutOf(job).byKey.get(key)!.parent!) as PassResult;
        const v = this.d.view(job.bookId, job.contentVersion);
        const unitOf = (l: Locator): string => v.blocks.find((x) => x.id === l.blockId)?.unitId ?? "";
        const later = (a: Point, c: Point): Point => (comparePoints(a, c) >= 0 ? a : c);
        const locOf = (p: Point): Locator => ({ blockId: v.blocks[p.seq]!.id, offset: p.offset });
        const out: StoredVerdicts = { supported: {}, knownBy: {}, common: {}, moved: {}, knownByAt: {} };
        parent.facts
          .filter((f) => f.verify)
          .forEach((f, i) => {
            const id = `f${i + 1}`;
            const vd = verdicts[id]!;
            // A fact served when any one citation is in bounds may not rest on another unit (D28): a reader
            // who reached only the cited unit would get what the other unit supplies.
            const home = unitOf(f.learned);
            const crosses = (x: Verdict): boolean => !f.composite && x.evidence.some((e) => e.unitId !== home);
            const reason = vd.supported
              ? crosses(vd)
                ? "rests on text in another unit"
                : null
              : (vd.reason ?? "the passage does not support it");
            if (vd.supported && !reason) {
              // The stamp moves to the latest text the verifier relied on, and that text joins the support.
              const last = vd.evidence[vd.evidence.length - 1]!.endPoint;
              if (comparePoints(last, f.learnedPoint) > 0)
                out.moved![f.id] = {
                  learned: locOf(last),
                  learnedPoint: last,
                  citations: vd.evidence
                    .filter((e) => comparePoints(e.endPoint, f.learnedPoint) > 0)
                    .map((e) => e.range),
                };
            }
            out.supported[f.id] = !reason;
            this.event(
              job,
              key,
              f.id,
              reason ? "unverified" : "verified",
              "support",
              reason
                ? `not supported: ${reason}`
                : out.moved![f.id]
                  ? "supported; stamp moved to its evidence"
                  : "supported",
            );
            const stamp = out.moved![f.id]?.learnedPoint ?? f.learnedPoint;
            if (f.knownBy?.length) {
              out.knownBy![f.id] = [];
              out.knownByAt![f.id] = [];
              f.knownBy.forEach((k, j) => {
                // The reader learns that someone knows no earlier than the fact (fiction §4.2), nor before
                // the evidence for it.
                const at = { seq: v.blocks.find((x) => x.id === k.learnedAt.blockId)!.seq, offset: k.learnedAt.offset };
                let p = later(at, stamp);
                if (k.citation) {
                  const kv = verdicts[`${id}k${j + 1}`]!;
                  const ok = kv.supported && !crosses(kv);
                  out.knownBy![f.id]!.push(ok);
                  if (!ok) this.event(job, key, f.id, "unverified", "known-by", `knownBy entry ${j + 1} not supported`);
                  else p = later(p, kv.evidence[kv.evidence.length - 1]!.endPoint);
                } else out.knownBy![f.id]!.push(true);
                out.knownByAt![f.id]!.push(comparePoints(p, at) > 0 ? locOf(p) : null);
              });
            }
            if (f.common) {
              // Common knowledge is stamped with the fact, so it may rest on nothing after the fact's stamp.
              const cv = verdicts[`${id}c`]!;
              out.common![f.id] =
                cv.supported &&
                !crosses(cv) &&
                comparePoints(cv.evidence[cv.evidence.length - 1]!.endPoint, stamp) <= 0;
              if (!out.common![f.id])
                this.event(job, key, f.id, "unverified", "common", "common knowledge not supported");
            }
          });
        return {
          status: "accepted",
          stored: out,
          summary: {
            unsupported: Object.values(out.supported).filter((x) => !x).length,
            moved: Object.keys(out.moved!).length,
          },
        };
      }
    }
  }

  // ---- Materialise --------------------------------------------------------------------------------

  apply(job: JobView, key: string): void {
    const s = this.layoutOf(job).byKey.get(key);
    if (!s) return;
    const run = this.run(job);
    transaction(this.d.db, () => {
      if (s.kind === "reg" || s.kind === "same") this.applyRegistry(job, run);
      else this.applySection(job, run, s.sectionId);
      this.updateReady(job, run);
    });
    this.d.knowledge.invalidate(job.bookId);
  }

  private decisions(bookId: string, facet: string): RegistryDecision[] {
    return (
      this.d.db
        .prepare(
          `SELECT id, kind, subject FROM registry_decisions WHERE book_id = ? AND facet = ? AND reverted_at IS NULL ORDER BY decided_at, id`,
        )
        .all(bookId, facet) as { id: string; kind: "merge" | "separate"; subject: string }[]
    ).map((r) => ({ id: r.id, kind: r.kind, subject: JSON.parse(r.subject) as RegistryDecision["subject"] }));
  }

  private mergeMap(bookId: string, facet: string): (id: string) => string {
    const m = new Map<string, string>();
    for (const d of this.decisions(bookId, facet))
      if (d.kind === "merge" && d.subject.from && d.subject.into) m.set(d.subject.from, d.subject.into);
    return (id) => {
      let x = id;
      for (let i = 0; i < 10 && m.has(x); i++) x = m.get(x)!;
      return x;
    };
  }

  /**
   * Replays every done registry step in order into the run's entities, aliases and same-as links, then the
   * links the same-person check found between those entities.
   */
  applyRegistry(job: JobView, run: RunRow): void {
    const stored = this.stored(job);
    const ops: RegistryOp[] = [];
    const payloads: Record<string, unknown> = {};
    // Where the job has same-person steps, only they link two people: the registry pass's own claims are
    // questions for them (claimedIn). A job planned before those steps existed keeps its claims.
    const checked = this.d.db
      .prepare(`SELECT 1 FROM job_steps WHERE job_id = ? AND step_key LIKE 'same:%' LIMIT 1`)
      .get(job.id);
    for (const s of this.layoutOf(job).steps)
      if (s.kind === "reg" && stored.has(s.key)) {
        const r = stored.get(s.key) as { ops: RegistryOp[]; payloads: Record<string, unknown> };
        ops.push(...(checked ? r.ops.filter((op) => op.op !== "same-as") : r.ops));
        for (const [k, p] of Object.entries(r.payloads)) if (!(k in payloads)) payloads[k] = p;
      }
    for (const s of this.layoutOf(job).steps)
      if (s.kind === "same" && stored.has(s.key)) ops.push(...(stored.get(s.key) as { ops: RegistryOp[] }).ops);
    const lang = this.lang(job.bookId);
    const built = buildRegistry(
      { bookId: job.bookId, facet: job.facet, lang },
      ops,
      this.decisions(job.bookId, job.facet),
    );
    const db = this.d.db;
    for (const t of ["entities", "aliases", "same_as_links", "registry_events"])
      db.prepare(`DELETE FROM ${t} WHERE run_id = ?`).run(run.id);
    const insE = db.prepare(
      `INSERT INTO entities (run_id, id, kind, name, payload, first_block, first_offset, present_block, present_offset, unit_first, citations)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    for (const e of built.entities) {
      const payload = payloads[`${e.kind}\u0000${normaliseTerm(e.name)}`];
      insE.run(
        run.id,
        e.id,
        e.kind,
        e.name,
        payload === undefined ? null : JSON.stringify(payload),
        e.first.loc.blockId,
        e.first.loc.offset,
        e.present?.loc.blockId ?? null,
        e.present?.loc.offset ?? null,
        JSON.stringify(e.unitFirst),
        JSON.stringify(e.citations),
      );
    }
    const insA = db.prepare(
      `INSERT OR IGNORE INTO aliases (run_id, entity_id, text, learned_block, learned_offset, unit_learned, citations) VALUES (?, ?, ?, ?, ?, ?, ?)`,
    );
    for (const a of built.aliases)
      insA.run(
        run.id,
        a.entityId,
        a.text,
        a.learned.loc.blockId,
        a.learned.loc.offset,
        JSON.stringify(a.unitLearned),
        JSON.stringify(a.citations),
      );
    const insS = db.prepare(
      `INSERT OR IGNORE INTO same_as_links (run_id, entity_a, entity_b, learned_block, learned_offset, citations) VALUES (?, ?, ?, ?, ?, ?)`,
    );
    for (const l of built.sameAs)
      insS.run(run.id, l.a, l.b, l.learned.blockId, l.learned.offset, JSON.stringify(l.citations));
    const insV = db.prepare(
      `INSERT INTO registry_events (run_id, seq, kind, entities, evidence, decided_by) VALUES (?, ?, ?, ?, ?, ?)`,
    );
    built.events.forEach((ev, i) =>
      insV.run(run.id, i, ev.kind, JSON.stringify(ev.entities), JSON.stringify(ev.evidence), ev.decidedBy),
    );
    // Registry names and aliases join the term index for this version, so the lint and the future-terms
    // set know them (ING-35); only new ones trigger a rebuild.
    const v = this.d.view(job.bookId, job.contentVersion);
    const have = new Set(
      (
        db
          .prepare(`SELECT term FROM term_contributions WHERE book_id = ? AND content_version = ? AND source = ?`)
          .all(job.bookId, job.contentVersion, job.facet) as { term: string }[]
      ).map((r) => r.term),
    );
    // Each kind says what its names add (EntityKindDecl.terms): all, only rare ones, or none.
    const m = this.module(job.facet);
    const policy = new Map(m.entityKinds.map((k) => [k.kind, k.terms ?? "name"]));
    // "Rare" is the term index's own classifier (ING-35: length, book frequency, inflections, the
    // language's reference list), so a facet never disagrees with the index about which words are rare.
    const ref = wordReference(lang);
    const rareSet = new Set(ref ? rareWords(v, ref).map((t) => normaliseTerm(t.term)) : []);
    const rare = (term: string): boolean => tokenize(term).some((t) => rareSet.has(t.norm));
    const adds = (kind: string, term: string): boolean => {
      const p = policy.get(kind) ?? "name";
      return p === "name" || (p === "rare" && rare(term));
    };
    const kindOf = new Map(built.entities.map((e) => [e.id, e.kind]));
    const add: TermContribution[] = [];
    for (const e of built.entities)
      if (!have.has(e.name) && adds(e.kind, e.name))
        add.push({ term: e.name, kind: "name", source: job.facet, entityId: e.id });
    for (const a of built.aliases)
      if (!have.has(a.text) && adds(kindOf.get(a.entityId) ?? "", a.text))
        add.push({ term: a.text, kind: "alias", source: job.facet, entityId: a.entityId });
    if (add.length) this.d.contribute(v, add);
  }

  /** Rebuilds one section's facts and quotations, and the snapshots of its progressive steps (ING-41). */
  applySection(job: JobView, run: RunRow, sectionId: string): void {
    const m = this.module(job.facet);
    const stored = this.stored(job);
    const layout = this.layoutOf(job);
    const root = this.mergeMap(job.bookId, job.facet);
    const db = this.d.db;
    db.prepare(`DELETE FROM facts WHERE run_id = ? AND section_id = ?`).run(run.id, sectionId);
    const insF = db.prepare(
      `INSERT OR IGNORE INTO facts (run_id, id, section_id, facet, type, payload, entities, learned_block, learned_offset, citations,
         all_citations, scope, provenance, story_time, known_by, common, verified)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'bounded', 'text', ?, ?, ?, ?)`,
    );
    // Admin merges apply to every entity reference: the fact's entities, its payload's entity fields and
    // its knownBy entries.
    const rootPayload = (type: string, payload: unknown): unknown => {
      const fields =
        type === knowledgeUpdateType(m.id) ? ["entityIds"] : m.factTypes.find((t) => t.type === type)?.entityFields;
      if (!fields?.length || !payload || typeof payload !== "object") return payload;
      const p = { ...(payload as Record<string, unknown>) };
      for (const f of fields)
        if (Array.isArray(p[f])) p[f] = [...new Set((p[f] as string[]).map(root))];
        else if (typeof p[f] === "string" && p[f]) p[f] = root(p[f]);
      return p;
    };
    const view = this.d.view(job.bookId, job.contentVersion);
    const seqIn = (l: Locator): number => view.blocks.find((x) => x.id === l.blockId)?.seq ?? -1;
    const locBefore = (a: Locator, b: Locator): boolean =>
      seqIn(a) < seqIn(b) || (seqIn(a) === seqIn(b) && a.offset < b.offset);
    const insertFact = (f: {
      id: string;
      type: string;
      payload: unknown;
      entities: string[];
      learned: Locator;
      citations: unknown;
      composite: boolean;
      storyTime: string | null;
      knownBy: KnownByEntry[] | null;
      common?: boolean;
      verified: boolean | null;
    }): void => {
      // One entry per entity and mode: the earliest (a later "told" never hides an earlier witness).
      let known = f.knownBy;
      if (known?.length) {
        const best = new Map<string, KnownByEntry>();
        for (const k0 of known) {
          const k = { ...k0, entityId: root(k0.entityId) };
          const key = `${k.entityId}\u0000${k.mode ?? ""}`;
          const cur = best.get(key);
          if (!cur || locBefore(k.learnedAt, cur.learnedAt)) best.set(key, k);
        }
        known = [...best.values()];
      }
      insF.run(
        run.id,
        f.id,
        sectionId,
        m.id,
        f.type,
        JSON.stringify(rootPayload(f.type, f.payload)),
        JSON.stringify([...new Set(f.entities.map(root))]),
        f.learned.blockId,
        f.learned.offset,
        JSON.stringify(f.citations),
        f.composite ? 1 : 0,
        f.storyTime ? JSON.stringify({ edtf: f.storyTime }) : null,
        known ? JSON.stringify(known) : null,
        f.common ? 1 : 0,
        f.verified === null ? null : f.verified ? 1 : 0,
      );
    };
    const insSnap = db.prepare(
      `INSERT OR REPLACE INTO snapshots (run_id, id, step_key, kind, subject_id, as_of_block, as_of_offset, scope_kind, unit_id, text, citations)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    let haveSpeakers = false;
    // The section's facts first, so the facet's deterministic derivations see them all (fiction N5).
    const kept: (StoredFact & { verified: boolean | null })[] = [];
    for (const s of layout.steps) {
      if (s.sectionId !== sectionId || (s.kind !== "loc" && s.kind !== "prog")) continue;
      const r = stored.get(s.key) as PassResult | undefined;
      if (!r) continue;
      const ver = layout.byKey.has(`ver:${s.key}`)
        ? (stored.get(`ver:${s.key}`) as StoredVerdicts | undefined)
        : undefined;
      for (const f of r.facts) {
        const k = applyVerdicts(f, ver);
        if (k) kept.push({ ...k, verified: f.verify ? true : null });
      }
    }
    // A fact naming an item of its own answer that was not kept no longer names it (PassBundle.answerKeys).
    const keptIds = new Set(kept.map((f) => f.id));
    for (const f of kept)
      if (f.answerRefs?.some((id) => !keptIds.has(id)))
        f.payload = dropIds(f.payload, new Set(f.answerRefs.filter((id) => !keptIds.has(id))));
    if (m.deriveKnownBy && kept.length) {
      const v = this.d.view(job.bookId, job.contentVersion);
      const pt = (l: Locator): Point => ({ seq: v.blocks.find((x) => x.id === l.blockId)!.seq, offset: l.offset });
      const extra = m.deriveKnownBy(
        kept.map((f) => ({
          id: f.id,
          type: f.type,
          payload: (f.payload ?? {}) as Record<string, unknown>,
          entities: f.entities,
          learned: f.learned,
          learnedPoint: f.learnedPoint,
          citations: f.citations.map((c) => ({ range: c, start: pt(c.start), end: pt(c.end) })),
          knownBy: f.knownBy ?? [],
        })),
      );
      for (const f of kept) {
        const add = extra.get(f.id);
        if (!add?.length) continue;
        // Kept alongside the model's entries; the served item keeps the earliest per entity and mode.
        f.knownBy = [...(f.knownBy ?? []), ...add];
      }
    }
    for (const f of kept) insertFact(f);
    for (const s of layout.steps) {
      if (s.sectionId !== sectionId) continue;
      if (s.kind === "loc" || s.kind === "prog") {
        const r = stored.get(s.key) as PassResult | undefined;
        if (s.kind === "prog") db.prepare(`DELETE FROM snapshots WHERE run_id = ? AND step_key = ?`).run(run.id, s.key);
        if (!r) continue;
        for (const sn of r.snapshots)
          insSnap.run(
            run.id,
            s.unitId ? `snp_${hashOf([sn.id, s.unitId]).slice(0, 24)}` : sn.id,
            s.key,
            sn.kind,
            sn.subjectId === "book" ? "book" : root(sn.subjectId),
            sn.asOf.blockId,
            sn.asOf.offset,
            s.unitId ? "unit" : "book",
            s.unitId ?? null,
            sn.text,
            JSON.stringify(sn.citations),
          );
      } else if (s.kind === "spk") {
        const r = stored.get(s.key) as { quotes: StoredQuote[] } | undefined;
        if (!r) continue;
        haveSpeakers = true;
        for (const q of r.quotes) insertFact(quoteFact(m.id, q));
      }
    }
    // With no extract binding, detected quotations are stored without speakers (ING-11, ING-33).
    if (!haveSpeakers && (job.options as JobOptions).deterministicOnly) {
      const qs = stored.get(`qd:${sectionId}`) as DetectedQuote[] | undefined;
      for (const q of qs ?? []) {
        const last = q.parts[q.parts.length - 1]!;
        insertFact(
          quoteFact(m.id, {
            id: `qte_${hashOf([m.id, q.parts]).slice(0, 24)}`,
            quote: q,
            speaker: null,
            learned: { blockId: last.blockId, offset: last.end },
            learnedPoint: { seq: last.seq, offset: last.end },
          }),
        );
      }
    }
  }

  /** The end of the longest prefix of sections whose steps are all done (ING-42). */
  private updateReady(job: JobView, run: RunRow): void {
    const layout = this.layoutOf(job);
    const rows = this.d.db.prepare(`SELECT step_key, state FROM job_steps WHERE job_id = ?`).all(job.id) as {
      step_key: string;
      state: string;
    }[];
    // Steps of the job as it was planned: one planned before a kind of step existed never has it.
    const open = new Set(rows.filter((r) => r.state !== "done").map((r) => r.step_key));
    const planned = new Set(rows.map((r) => r.step_key));
    let through: number | null = null;
    for (const sec of layout.sections) {
      const all = layout.steps
        .filter((s) => s.sectionId === sec.id)
        .every((s) => (planned.has(s.key) ? !open.has(s.key) : s.kind === "same"));
      if (!all) break;
      through = sec.lastSeq;
    }
    this.d.db.prepare(`UPDATE extraction_runs SET ready_through_seq = ? WHERE id = ?`).run(through, run.id);
    this.d.progress(job, through);
  }

  /** Re-materialises a run from its cached results (an admin decision changed, ING-I6). */
  rematerialise(job: JobView): void {
    const run = this.run(job);
    transaction(this.d.db, () => {
      this.applyRegistry(job, run);
      for (const s of this.layoutOf(job).sections) this.applySection(job, run, s.id);
    });
    this.d.knowledge.invalidate(job.bookId);
  }

  // ---- Finish -------------------------------------------------------------------------------------

  /** The new run becomes the active one in one transaction; the old one is superseded (ING-42, ING-D3). */
  complete(job: JobView): void {
    const m = this.module(job.facet);
    const run = this.run(job);
    const now = this.d.clock.now().toISOString();
    transaction(this.d.db, () => {
      this.d.db
        .prepare(
          `UPDATE extraction_runs SET active = 0, state = 'superseded', superseded_at = ? WHERE book_id = ? AND facet = ? AND active = 1`,
        )
        .run(now, job.bookId, job.facet);
      this.d.db
        .prepare(`UPDATE extraction_runs SET active = 1, state = 'complete', completed_at = ? WHERE id = ?`)
        .run(now, run.id);
    });
    // Terms the facet declares from its facts join the index (facet contract §4).
    if (m.terms) {
      const facts = this.d.db.prepare(`SELECT type, payload FROM facts WHERE run_id = ?`).all(run.id) as {
        type: string;
        payload: string;
      }[];
      const add = new Set<string>();
      for (const f of facts) for (const t of m.terms({ type: f.type, payload: JSON.parse(f.payload) })) add.add(t);
      if (add.size)
        this.d.contribute(
          this.d.view(job.bookId, job.contentVersion),
          [...add].map((term) => ({ term, kind: "facet" as const, source: job.facet })),
        );
    }
    this.d.knowledge.invalidate(job.bookId);
  }

  ended(job: JobView, state: "failed" | "cancelled"): void {
    if (!job.runId) return;
    // A run that never became active serves nothing more; its step results stay cached.
    this.d.db.prepare(`UPDATE extraction_runs SET state = ? WHERE id = ? AND active = 0`).run(state, job.runId);
    for (const t of ["entities", "aliases", "same_as_links", "facts", "snapshots", "registry_events"])
      this.d.db
        .prepare(`DELETE FROM ${t} WHERE run_id = ? AND run_id IN (SELECT id FROM extraction_runs WHERE active = 0)`)
        .run(job.runId);
    this.d.knowledge.invalidate(job.bookId);
  }
}

function quoteFact(
  facet: string,
  q: StoredQuote,
): {
  id: string;
  type: string;
  payload: unknown;
  entities: string[];
  learned: Locator;
  citations: unknown;
  composite: boolean;
  storyTime: null;
  knownBy: null;
  verified: null;
} {
  return {
    id: q.id,
    type: quotationType(facet),
    // Attribution (fiction §4.2): explicit when the text names the speaker (a script label, or cited
    // evidence), inferred when the model chose without it, unknown with no speaker kept.
    payload: {
      text: q.quote.text,
      ...(q.quote.label ? { label: q.quote.label } : {}),
      attribution: q.quote.label ? "explicit" : !q.speaker ? "unknown" : q.explicit ? "explicit" : "inferred",
      ...(q.speaker && q.confidence !== undefined ? { confidence: q.confidence } : {}),
    },
    entities: q.speaker ? [q.speaker] : [],
    learned: q.learned,
    citations: q.quote.parts.map((p) => ({
      start: { blockId: p.blockId, offset: p.start },
      end: { blockId: p.blockId, offset: p.end },
    })),
    composite: false,
    storyTime: null,
    knownBy: null,
    verified: null,
  };
}

/**
 * A verification pass's default cost model from its parent pass's (D28): one call per window, more when a
 * window has over verifyChunk candidates (a fact is about 60 output tokens of the pass). Each call carries
 * the window's text once (about 150,000 tokens per 100,000 words), each candidate's statement and
 * citations (about 200 tokens) and the text before the window; each verdict quotes its evidence.
 */
function verifyCost(parent: PassCost["model"]): PassCost["model"] {
  const facts = Math.ceil(parent.outputTokensPer100k / 60);
  return {
    callsPer100k: Math.ceil(facts / verifyChunk),
    inputTokensPer100k: 150_000 + facts * 200,
    outputTokensPer100k: facts * 50,
    perCall: { inputTokens: 400 + Math.ceil(verifyBeforeChars / 4), outputTokens: 150 },
  };
}

/** What a verification step stores (D28): verdicts per fact, and the stamps its evidence moved. */
interface StoredVerdicts {
  supported: Record<string, boolean>;
  /** Per fact: which of its model-given knownBy entries held. */
  knownBy?: Record<string, boolean[]>;
  common?: Record<string, boolean>;
  /** Facts whose evidence ends after their stamp: the new stamp and the evidence that joins the support. */
  moved?: Record<string, { learned: Locator; learnedPoint: Point; citations: TextRange[] }>;
  /** Per fact, per knownBy entry: a later learnedAt from its evidence, or null. */
  knownByAt?: Record<string, (Locator | null)[]>;
}

/**
 * A pass's fact as verification leaves it: null when not supported; otherwise with the stamp its
 * evidence moved, only the knownBy entries and "common" that held, and no knownBy entry before the
 * fact itself (fiction §4.2).
 */
function applyVerdicts(f: StoredFact, ver: StoredVerdicts | undefined): StoredFact | null {
  if (!f.verify) return f;
  if (!ver?.supported[f.id]) return null;
  const mv = ver.moved?.[f.id];
  const out: StoredFact = mv
    ? { ...f, learned: mv.learned, learnedPoint: mv.learnedPoint, citations: [...f.citations, ...mv.citations] }
    : { ...f };
  if (out.knownBy?.length) {
    const held = ver.knownBy?.[f.id];
    const at = ver.knownByAt?.[f.id];
    out.knownBy = out.knownBy
      .map((k, j) => ({ ...k, learnedAt: at?.[j] ?? k.learnedAt }))
      .filter((_, j) => held?.[j] === true);
  }
  if (out.common && ver.common?.[f.id] !== true) delete out.common;
  return out;
}

/** A payload with the given ids cleared (an item of the same answer that verification did not keep). */
function dropIds(v: unknown, ids: ReadonlySet<string>): unknown {
  if (typeof v === "string") return ids.has(v) ? "" : v;
  if (Array.isArray(v)) return v.map((x) => dropIds(x, ids));
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, dropIds(x, ids)]));
  return v;
}

/** Verify candidates in calls of at most verifyChunk, each with the whole window (D28). */
function verifyGroups(cs: VerifyBundle["candidates"]): VerifyBundle["candidates"][] {
  const out: VerifyBundle["candidates"][] = [];
  for (let i = 0; i < cs.length; i += verifyChunk) out.push(cs.slice(i, i + verifyChunk));
  return out;
}

/** The runner side of extraction: one structured call per bundle (two when asked again). */
export const extractionExecutor: Executor = {
  kind: EXTRACT,
  async run(bundle: unknown, ctx: ExecContext): Promise<ExecResult> {
    let b = bundle as Bundle;
    const groups = b.kind === "verify" ? verifyGroups(b.candidates) : [];
    if (b.kind === "verify" && groups.length > 1) {
      // One call per window (D28), split into bounded calls when the window has many candidates (see
      // verifyChunk); the verdicts are joined into one answer.
      const verdicts: unknown[] = [];
      const out: ExecResult = { raw: null, calls: 0, tokensIn: 0, tokensOut: 0 };
      for (const candidates of groups) {
        const r = await extractionExecutor.run({ ...b, candidates }, ctx);
        verdicts.push(...((r.raw as { verdicts?: unknown[] })?.verdicts ?? []));
        out.calls += r.calls;
        out.tokensIn += r.tokensIn;
        out.tokensOut += r.tokensOut;
      }
      return { ...out, raw: { verdicts } };
    }
    if (b.kind === "same") {
      const out: ExecResult = { raw: null, calls: 0, tokensIn: 0, tokensOut: 0 };
      const raw = await askSame(b, async (parts) => {
        const r = await ctx.layer.structured<{ pairs: Record<string, unknown>[] }>(
          { ...ctx.call, role: b.role },
          { parts, schema: alikeSchema, maxOutputTokens: sameMaxOutput },
        );
        out.calls++;
        out.tokensIn += r.usage.inputTokens;
        out.tokensOut += r.usage.outputTokens;
        return r.value.pairs;
      });
      return { ...out, raw };
    }
    if (b.kind === "speakers" && ctx.hint?.length) b = { ...b, again: ctx.hint };
    const pairs = b.kind === "registry" ? alikeNames(ctx.hint) : [];
    if (b.kind === "registry" && pairs.length) {
      const r = await ctx.layer.structured(
        { ...ctx.call, role: b.role },
        { parts: alikeParts(b, pairs), schema: alikeSchema, maxOutputTokens: 1_000 },
      );
      return {
        raw: linkAlike(b, ctx.previous, pairs, r.value),
        calls: 1,
        tokensIn: r.usage.inputTokens,
        tokensOut: r.usage.outputTokens,
      };
    }
    const schema = outputSchema(b);
    // Facts, updates and snapshots are judged one by one, so a malformed one costs itself, not the answer.
    const byItem = b.kind === "local" || b.kind === "progressive";
    const r = await ctx.layer.structured(
      { ...ctx.call, role: b.role },
      {
        parts: requestParts(b, b.kind === "speakers" ? undefined : ctx.hint),
        schema,
        ...(byItem ? { accept: itemEnvelope(schema) } : {}),
        maxOutputTokens: b.kind === "local" || b.kind === "progressive" ? b.maxOutputTokens : defaultMaxOutput,
      },
    );
    let raw: unknown = byItem ? markInvalidItems(schema, r.value) : r.value;
    if (b.kind === "speakers" && ctx.hint?.length && ctx.previous) {
      // Merge: the second answer replaces the first only for the quotations asked again.
      const prev = ((ctx.previous as { speakers?: { q: string }[] }).speakers ?? []).filter(
        (x) => !ctx.hint!.includes(x.q),
      );
      raw = { speakers: [...prev, ...((r.value as { speakers?: unknown[] }).speakers ?? [])] };
    }
    return { raw, calls: 1, tokensIn: r.usage.inputTokens, tokensOut: r.usage.outputTokens };
  },
};

/**
 * A progressive pass's steps over one section (ING-16): cut every N blocks, at least every N words, and
 * at the end of each unit of the listed kinds, then windowed to the context (ING-22).
 */
function progressiveChunks(v: TextView, blocks: readonly Block[], p: PassDecl, maxChars: number): Block[][] {
  const g = p.granularity ?? {};
  const cuts: Block[][] = [];
  let cur: Block[] = [];
  let w = 0;
  for (const b of blocks) {
    cur.push(b);
    w += words([b]);
    const u = b.unitId ? v.unit(b.unitId) : undefined;
    const unitEnd = !!u && u.endSeq === b.seq && (g.unitEnds ?? []).includes(u.kind);
    if ((g.everyBlocks && cur.length >= g.everyBlocks) || (g.everyWords && w >= g.everyWords) || unitEnd) {
      cuts.push(cur);
      cur = [];
      w = 0;
    }
  }
  if (cur.length) cuts.push(cur);
  return cuts.flatMap((c) => windows(c, maxChars, 0));
}

/**
 * The current versions of one type's facts (`LatestReads`), given and returned in reading order, with the
 * facts of other types untouched. Pure and deterministic: the same inputs always give the same handles.
 */
export function latestOnly<F extends { item: { id: string; type: string; entities: string[]; payload: unknown } }>(
  facts: readonly F[],
  r: LatestReads,
  m: Pick<FacetModule, "factTypes">,
  words: ReadonlySet<string>,
): F[] {
  const mine = facts.filter((f) => f.item.type === r.type);
  const refs = m.factTypes.find((t) => t.type === r.type)?.factRefs ?? [];
  const field = (f: F, k: string): unknown => (f.item.payload as Record<string, unknown> | null)?.[k];
  const replaced = new Set(mine.flatMap((f) => refs.map((k) => field(f, k))));
  const last = new Map<string, F>();
  for (const f of mine) {
    if (replaced.has(f.item.id)) continue;
    const key = [...r.by.map((k) => lexicalTerms(String(field(f, k) ?? "")).join(" ")), ...f.item.entities.toSorted()];
    last.set(JSON.stringify(key), f);
  }
  const near = (f: F): number =>
    new Set(lexicalTerms(payloadStrings(f.item.payload).join(" ")).filter((w) => words.has(w))).size;
  const kept = [...last.values()]
    .map((f) => ({ f, near: near(f), at: mine.indexOf(f) }))
    .sort((a, b) => b.near - a.near || b.at - a.at)
    .slice(0, r.max);
  const keep = new Set(kept.map((x) => x.f));
  return facts.filter((f) => f.item.type !== r.type || keep.has(f));
}

/** What a linked fact says, for the verifier: its statement or conclusion, never its id. */
function describeLinked(payload: unknown): string {
  const p = (payload ?? {}) as Record<string, unknown>;
  for (const k of ["statement", "conclusion", "text"]) if (typeof p[k] === "string") return p[k] as string;
  return "a linked item";
}

/** A payload with internal ids replaced by what they stand for (or a neutral word when unknown). */
function readableIds(v: unknown, linked: ReadonlyMap<string, string>): unknown {
  if (typeof v === "string") {
    if (/^fct_[0-9a-f]+$/.test(v)) return linked.get(v) ?? "a linked item";
    if (/^ent_[0-9a-z]+$/.test(v)) return "an entity";
    return v;
  }
  if (Array.isArray(v)) return v.map((x) => readableIds(x, linked));
  if (v && typeof v === "object")
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, readableIds(x, linked)]));
  return v;
}
