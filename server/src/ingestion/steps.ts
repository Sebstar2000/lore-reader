// SPDX-License-Identifier: AGPL-3.0-only
// Extraction steps: the input bundle the server assembles, the output schema and request a runner sends,
// and the validation the server runs on the raw result before anything is stored (ING-16 to ING-20,
// ING-25, ING-26, ING-33, ING-34, G6). Validation functions are pure, so the eval harness runs them on
// fixtures (QA-20a) exactly as the server does.
//
// Facet code never sees stored knowledge (ING-I2): it supplies instructions and schemas, and gets
// everything else from the bundle. Output scope is never asked of the model; Release 1 passes produce
// only `bounded` data (ING-19, ING-I7).
import { comparePoints, type Locator, type Point, type TextRange } from "@lore/api";
import type { PortableSchema } from "../ai/schema.ts";
import { validate } from "../ai/schema.ts";
import type { Part } from "../ai/types.ts";
import { Matcher, matchTerm, type TermEntry, normaliseTerm } from "../boundary/terms.ts";
import { hashOf } from "./jobs.ts";
import type { RegistryOp } from "./entities.ts";
import { resolveMentions, type KnownEntity, type Mention } from "./entities.ts";
import type { DetectedQuote } from "./quotes.ts";
import { checkSpeakers } from "./quotes.ts";
import type { KnownByEntry } from "./registry.ts";
import { isEdtf, payloadStrings, resolveCitation, type ResolvedRange, type StepBlock } from "./text.ts";

export type StepKind = "registry" | "local" | "progressive" | "quotes" | "speakers" | "verify" | "same";

export interface RegistryEntry {
  h: string;
  id: string;
  kind: string;
  name: string;
  aliases: string[];
  firstSeen: Point;
}

export interface PrevSnapshot {
  kind: string;
  subject: string;
  asOf: Point;
  text: string;
}

export interface DepFact {
  facet: string;
  type: string;
  payload: unknown;
  learnedAt: Point;
  /** The handle a pass may cite (`f3`) and the fact it stands for: facts of the facet's own earlier passes. */
  h?: string;
  id?: string;
  /**
   * The fact's own citations, with their end points. A fact that links this one by handle takes them on
   * as its own required support, so its stamp and its eligibility follow everything it rests on.
   */
  support?: { range: TextRange; endPoint: Point }[];
}

interface Base {
  v: 1;
  step: string;
  kind: StepKind;
  bookId: string;
  facet: string;
  facetVersion: string;
  promptVersion: string;
  model: string | null;
  /** The provider role the step calls (`extract`, or `judge` for verification when one is bound). */
  role: "extract" | "judge";
  /** The latest point any input may cover (ING-17, ING-I1). */
  horizon: Point;
  /** Book language, for quotation and name rules. */
  lang: string;
}

export interface RegistryBundle extends Base {
  kind: "registry";
  instructions: string;
  blocks: StepBlock[];
  registry: RegistryEntry[];
  entityKinds: { kind: string; description: string; payloadSchema?: PortableSchema; people?: boolean }[];
}

export interface PassBundle extends Base {
  kind: "local" | "progressive";
  pass: string;
  instructions: string;
  blocks: StepBlock[];
  registry: RegistryEntry[];
  snapshots: PrevSnapshot[];
  facts: DepFact[];
  factTypes: {
    type: string;
    description: string;
    schema: PortableSchema;
    storyTime: boolean;
    knownBy: boolean;
    knownByModes?: string[];
    common?: boolean;
    entityFields?: string[];
  }[];
  snapshotKinds: { kind: string; description: string; subjects?: "book" | { entityKinds: string[] } }[];
  /**
   * Items carry a `key` (c1, c2, ...) that later items of the same answer may name in their fact
   * references, so one call can return facts and the facts that build on them (PassDecl facts with
   * factRefs to types the pass itself returns).
   */
  answerKeys?: boolean;
  /** A valid book-subject snapshot must come back, unless the window adds nothing (PassDecl.snapshotRequired). */
  snapshotRequired?: boolean;
  maxOutputTokens: number;
  /** Earlier facts this step may record knowledge updates for (`PassDecl.updates`), by handle k1, k2, ... */
  updatable?: {
    k: string;
    id: string;
    type: string;
    /** The fact's statement with names at the step's horizon, as the model is shown it. */
    statement: string;
    /** The fact's typed statement with `{{entityId}}` placeholders, kept for verification. */
    template: string;
    modes: string[];
    /** Where the reader learns the fact: an update cannot come before it. */
    learnedPoint: Point;
  }[];
  /** The fact type knowledge updates are stored as, and whether they are verified. */
  updates?: { type: string; verify: boolean };
}

export interface SpeakersBundle extends Base {
  kind: "speakers";
  blocks: StepBlock[];
  registry: RegistryEntry[];
  quotes: { q: string; text: string }[];
  /** Quotes asked a second time (ING-33). */
  again?: string[];
}

/**
 * One check per pass window (D28): the verifier reads the window the extractor read, judges every
 * candidate, and quotes the text each one rests on. The server moves a fact's stamp to the end of the
 * latest quote, so text the verifier relied on is never after the fact's stamp (ING-25, B4).
 */
export interface VerifyBundle extends Base {
  kind: "verify";
  /** The pass window, by block handle: the only text evidence may quote. */
  blocks: StepBlock[];
  /** The section's text just before the window, for context only (never quotable). */
  before: string;
  candidates: {
    id: string;
    type: string;
    statement: string;
    /** The fact's entities, by name and kind as known at its stamp. */
    entities: string[];
    /** Its citations: `[b3] text` inside the window, `(earlier) text` for support before it. */
    cited: string[];
  }[];
}

/** One of the two people a same-person question is about, by the names this step's text uses. */
export interface SamePerson {
  id: string;
  names: SameName[];
  firstSeen: Point;
}

/** The same-person check (ING-31): which pairs of known people this text shows to be one person. */
export interface SameBundle extends Base {
  kind: "same";
  blocks: StepBlock[];
  /** Pairs both named in the text and not known to be one person yet, as `p1`, `p2`... */
  pairs: { p: string; a: SamePerson; b: SamePerson }[];
}

export type Bundle = RegistryBundle | PassBundle | SpeakersBundle | VerifyBundle | SameBundle;

// ---- Requests (the runner side) -------------------------------------------------------------------

const citationSchema: PortableSchema = {
  type: "object",
  properties: {
    h: { type: "string", description: "The handle of the block, for example b3." },
    quote: { type: "string", description: "An exact, short substring of that block." },
  },
  required: ["h", "quote"],
  additionalProperties: false,
};
const citations: PortableSchema = { type: "array", items: citationSchema, minItems: 1 };

/** The lists of an answer that are judged item by item: `facts.<type>`, `updates` and `snapshots`. */
function itemLists(
  schema: PortableSchema,
  edit: (list: PortableSchema & { type: "array" }, path: string[]) => PortableSchema,
): PortableSchema {
  const walk = (s: PortableSchema, path: string[]): PortableSchema =>
    s.type === "array"
      ? edit(s, path)
      : s.type === "object"
        ? {
            ...s,
            properties: Object.fromEntries(Object.entries(s.properties).map(([k, v]) => [k, walk(v, [...path, k])])),
          }
        : s;
  return walk(schema, []);
}

/** The answer's shape with its items left open, for a reply judged item by item (StructuredInput.accept). */
export function itemEnvelope(schema: PortableSchema): PortableSchema {
  const open = itemLists(schema, () => ({ type: "array", items: { type: "object", properties: {} } }));
  // Keys the schema does not name are left for markInvalidItems and validation, which ignore or place them.
  const loose = (s: PortableSchema): PortableSchema =>
    s.type === "object"
      ? {
          type: "object",
          properties: Object.fromEntries(Object.entries(s.properties).map(([k, v]) => [k, loose(v)])),
          ...(s.required ? { required: s.required } : {}),
        }
      : s;
  return loose(open);
}

/**
 * The normaliser ING-20 allows, for slips that lose nothing:
 * - an entity given as an object that holds nothing but one handle (`{ "h": "e2" }`, the way citations are, or
 *   `{ "e2": "" }`) is the handle "e2";
 * - a missing entity list is an empty one, and a citation list put inside the payload is the item's;
 * - the handle of another item put before the words that describe it ("c31: people do wrong ...") is not part
 *   of those words.
 * Keys the schema does not name are dropped after it (dropUnknownKeys).
 */
function tidyItem(raw: unknown): unknown {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return raw;
  const item = { citations: [], ...(raw as Record<string, unknown>) } as Record<string, unknown>;
  if ("payload" in item) item["entities"] ??= [];
  const { citations: nested, ...payload } = (item["payload"] ?? {}) as Record<string, unknown>;
  if (Array.isArray(nested) && Array.isArray(item["citations"]) && item["citations"].length === 0) {
    item["citations"] = nested;
    item["payload"] = payload;
  }
  // A snapshot's citation with a slip in it counts as one that does not resolve (validatePass).
  if ("subject" in item && Array.isArray(item["citations"]))
    item["citations"] = item["citations"].map((c) => (validate(citationSchema, c).length ? { h: "", quote: "" } : c));
  const plain = (e: unknown): unknown => {
    if (!e || typeof e !== "object") return e;
    const [only, ...more] = Object.entries(e);
    if (!only || more.length) return e;
    const handle = [only[1], only[0]].find((v) => typeof v === "string" && /^e\d+$/.test(v));
    return handle ?? e;
  };
  if (Array.isArray(item["entities"])) item["entities"] = item["entities"].map(plain);
  const words = (v: unknown): unknown =>
    typeof v === "string"
      ? v.replace(/^[cf]\d+:\s+(?=\S)/, "")
      : Array.isArray(v)
        ? v.map(words)
        : v && typeof v === "object"
          ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, words(x)]))
          : v;
  if ("payload" in item) item["payload"] = words(item["payload"]);
  return item;
}

/** The value without the keys its schema does not name: nothing would read them, and the rest is judged as it is. */
function dropUnknownKeys(schema: PortableSchema, v: unknown): unknown {
  if (schema.type === "array") return Array.isArray(v) ? v.map((x) => dropUnknownKeys(schema.items, x)) : v;
  if (schema.type !== "object" || !v || typeof v !== "object" || Array.isArray(v)) return v;
  return Object.fromEntries(
    Object.entries(v)
      .filter(([k]) => k in schema.properties)
      .map(([k, x]) => [k, dropUnknownKeys(schema.properties[k]!, x)]),
  );
}

/** Replaces each item that does not fit its schema by `{ invalid: why }`, which validation rejects. */
export function markInvalidItems(schema: PortableSchema, value: unknown): unknown {
  // Snapshots put inside the facts object are the answer's own.
  const { snapshots, ...facts } = itemsOf(value, "facts");
  let out =
    Array.isArray(snapshots) && !("snapshots" in (value as object))
      ? { ...(value as object), facts, snapshots }
      : value;
  itemLists(schema, (list, path) => {
    // Updates carry no citation list, so only an item whose schema has one is given an empty one.
    const cites = list.items.type === "object" && "citations" in list.items.properties;
    const set = (v: unknown, p: string[]): unknown => {
      if (p.length) {
        const o = v as Record<string, unknown>;
        return p[0]! in o ? { ...o, [p[0]!]: set(o[p[0]!], p.slice(1)) } : o;
      }
      return (v as unknown[]).map((raw) => {
        const x = dropUnknownKeys(list.items, cites ? tidyItem(raw) : raw);
        const errs = validate(list.items, x);
        return errs.length ? { invalid: errs.slice(0, 3).join("; ") } : x;
      });
    };
    out = set(out, path);
    return list;
  });
  return out;
}

export function outputSchema(b: Bundle): PortableSchema {
  switch (b.kind) {
    case "same":
      return alikeSchema;
    case "registry": {
      const props: Record<string, PortableSchema> = {};
      for (const k of b.entityKinds) {
        const item: Record<string, PortableSchema> = {
          name: { type: "string", description: "The name exactly as written in the text." },
          h: { type: "string" },
          quote: { type: "string", description: "An exact substring of that block containing the name." },
          present: { type: "boolean", description: "Whether the entity appears on the page here, not only mentioned." },
          aliasOf: {
            type: "string",
            description:
              "When this name belongs to a person or thing already named under a different name: the handle of that known entity, or, if it is not among them, that other name exactly as you listed it (for Toby Vane: Mr. Vane). Otherwise empty.",
          },
          sameAs: {
            type: "string",
            description: "The handle of a known entity the text reveals here to be the same, or empty.",
          },
        };
        if (k.payloadSchema) item["payload"] = k.payloadSchema;
        props[k.kind] = {
          type: "array",
          items: {
            type: "object",
            properties: item,
            required: ["name", "h", "quote", "present", "aliasOf", "sameAs"],
            additionalProperties: false,
          },
        };
      }
      return {
        type: "object",
        properties: { mentions: { type: "object", properties: props, additionalProperties: false } },
        required: ["mentions"],
        additionalProperties: false,
      };
    }
    case "local":
    case "progressive": {
      const facts: Record<string, PortableSchema> = {};
      for (const t of b.factTypes) {
        const item: Record<string, PortableSchema> = {
          ...(b.answerKeys
            ? {
                key: {
                  type: "string",
                  description: "A short label for this item (c1, c2, ...) that later items of this answer can name.",
                } as PortableSchema,
              }
            : {}),
          payload: t.schema,
          entities: { type: "array", items: { type: "string", description: "An entity handle such as e2." } },
          citations,
        };
        if (t.storyTime) item["storyTime"] = { type: "string", description: "An EDTF date, or empty." };
        if (t.knownBy) {
          const entry: Record<string, PortableSchema> = {
            entity: { type: "string", description: "The handle of an entity who knows this." },
            h: { type: "string", description: "The block where the text shows they know it." },
            quote: { type: "string", description: "An exact short substring of that block." },
          };
          if (t.knownByModes?.length) entry["mode"] = { type: "string", enum: t.knownByModes };
          item["knownBy"] = {
            type: "array",
            items: {
              type: "object",
              properties: entry,
              required: Object.keys(entry),
              additionalProperties: false,
            },
          };
        }
        if (t.common)
          item["common"] = { type: "boolean", description: "Common knowledge in the story world (everyone knows it)." };
        facts[t.type] = {
          type: "array",
          items: {
            type: "object",
            properties: item,
            // Every property is required (strict structured output); empty values mean none.
            required: Object.keys(item),
            additionalProperties: false,
          },
        };
      }
      const props: Record<string, PortableSchema> = {
        facts: { type: "object", properties: facts, additionalProperties: false },
      };
      if (b.updatable?.length) {
        const modes = [...new Set(b.updatable.flatMap((u) => u.modes))];
        const item: Record<string, PortableSchema> = {
          fact: { type: "string", enum: b.updatable.map((u) => u.k), description: "The earlier fact's handle." },
          entities: {
            type: "array",
            items: { type: "string", description: "An entity handle such as e2." },
            description: "Who learns it here (empty if it only becomes common knowledge).",
          },
          ...(modes.length ? { mode: { type: "string", enum: modes } } : {}),
          public: { type: "boolean", description: "It becomes common knowledge in the story world here." },
          h: { type: "string", description: "The block that shows it." },
          quote: { type: "string", description: "An exact short substring of that block." },
        };
        props["updates"] = {
          type: "array",
          items: { type: "object", properties: item, required: Object.keys(item), additionalProperties: false },
        };
      }
      if (b.snapshotKinds.length)
        props["snapshots"] = {
          type: "array",
          items: {
            type: "object",
            properties: {
              kind: { type: "string", enum: b.snapshotKinds.map((k) => k.kind) },
              subject: { type: "string", description: "An entity handle, or book." },
              text: { type: "string" },
              citations: { type: "array", items: citationSchema },
            },
            required: ["kind", "subject", "text", "citations"],
            additionalProperties: false,
          },
        };
      return {
        type: "object",
        properties: props,
        required: ["facts", ...(props["updates"] ? ["updates"] : [])],
        additionalProperties: false,
      };
    }
    case "speakers":
      return {
        type: "object",
        properties: {
          speakers: {
            type: "array",
            items: {
              type: "object",
              properties: {
                q: { type: "string" },
                speaker: { type: "string", description: "The speaker's entity handle, or empty if unclear." },
                confidence: { type: "number", minimum: 0, maximum: 1 },
                h: { type: "string", description: "Where the text names the speaker: a block handle, or empty." },
                quote: { type: "string", description: "An exact substring naming the speaker, or empty." },
              },
              required: ["q", "speaker", "confidence", "h", "quote"],
              additionalProperties: false,
            },
          },
        },
        required: ["speakers"],
        additionalProperties: false,
      };
    case "verify":
      return {
        type: "object",
        properties: {
          verdicts: {
            type: "array",
            items: {
              type: "object",
              properties: {
                id: { type: "string" },
                supported: { type: "boolean" },
                evidence: {
                  type: "array",
                  description: "Where the passage supports it: every piece of text it rests on.",
                  items: {
                    type: "object",
                    properties: {
                      h: { type: "string", description: "A block handle of the passage." },
                      quote: { type: "string", description: "An exact short substring of that block." },
                    },
                    required: ["h", "quote"],
                    additionalProperties: false,
                  },
                },
              },
              required: ["id", "supported", "evidence"],
              additionalProperties: false,
            },
          },
        },
        required: ["verdicts"],
        additionalProperties: false,
      };
  }
}

const rules =
  "Use only the text given here. Do not use anything you may remember about this or any other book, " +
  "and do not mention anything the text given here does not say. Cite each item with a block handle and an " +
  "exact short quote from that block. Reply with JSON only.";

function textPart(blocks: readonly StepBlock[]): string {
  // Unit starts are marked, so the model can keep each unit's items to that unit (a reader may reach one
  // unit and not the next under per-unit, BND-3).
  const out: string[] = [];
  blocks.forEach((x, i) => {
    if (x.unitId && x.unitId !== blocks[i - 1]?.unitId) out.push(unitMark);
    else if (!x.unitId && i > 0 && blocks[i - 1]!.unitId) out.push(unitEndMark);
    out.push(`[${x.h}]${x.speaker ? ` (${x.speaker})` : ""} ${x.text}`);
  });
  return out.join("\n");
}

const unitMark =
  "--- A new unit begins here (an essay, entry, letter or discourse): cite and describe each item within one unit only. ---";
const unitEndMark = "--- The unit ends here. ---";

function registryPart(reg: readonly RegistryEntry[]): string {
  if (reg.length === 0) return "Known entities: none yet.";
  return `Known entities:\n${reg.map((e) => `${e.h}: ${e.name} (${e.kind})${e.aliases.length ? `, also ${e.aliases.join(", ")}` : ""}`).join("\n")}`;
}

/** Two names of a registry answer that may be one person's, as a hint for the second question (ING-29). */
interface AlikeNames {
  name: string;
  kind: string;
  like: string;
}
const alikeMark = "alike:";
const alikeHint = (a: AlikeNames): string => alikeMark + JSON.stringify([a.kind, a.name, a.like]);

/** The pairs a registry step's hint asks about; empty when the hint is about terms (ING-34). */
export function alikeNames(hint: readonly string[] | undefined): AlikeNames[] {
  return (hint ?? [])
    .filter((h) => h.startsWith(alikeMark))
    .map((h) => {
      const [kind, name, like] = JSON.parse(h.slice(alikeMark.length)) as [string, string, string];
      return { kind, name, like };
    });
}

export const alikeSchema: PortableSchema = {
  type: "object",
  properties: {
    pairs: {
      type: "array",
      items: {
        type: "object",
        properties: {
          pair: { type: "string", description: "p1, p2, ..." },
          same: { type: "boolean" },
          h: { type: "string", description: "The block that shows they are one person, or empty." },
          quote: { type: "string", description: "The exact words of that block that show it, or empty." },
        },
        required: ["pair", "same", "h", "quote"],
        additionalProperties: false,
      },
    },
  },
  required: ["pairs"],
  additionalProperties: false,
};

/** Asks only whether the names in each pair are one person's, and where; the rest of the first answer stands. */
export function alikeParts(b: RegistryBundle, pairs: readonly AlikeNames[]): Part[] {
  return [
    {
      kind: "system",
      cacheable: true,
      text: `${rules}\nEach pair below gives a name used in the text and one already met, there or among the known entities. Say for each pair whether the text has shown, by the first place it uses the first name, that they name one person: the same surname with a title, a first name or a nickname, used of someone already in view, does. Quote the first place that uses the first name, with the words that show it. Answer false when the text shows two people (relatives, for example), leaves it open there, or reveals only later that they are one.`,
    },
    { kind: "context", text: registryPart(b.registry) },
    { kind: "user", text: textPart(b.blocks) },
    { kind: "user", text: pairs.map((p, i) => `p${i + 1}: ${p.name} | ${p.like}`).join("\n") },
  ];
}

/**
 * The first registry answer with each name found to be another's marked as its alias. The alias is learned
 * where the name is first read, so a yes counts only with a quote that shows it there: what the text shows
 * afterwards is a reveal (ING-31), and the names stay two entities.
 */
export function linkAlike(b: RegistryBundle, first: unknown, pairs: readonly AlikeNames[], answer: unknown): unknown {
  const groups = itemsOf(first, "mentions");
  const mentionsOf = (kind: string): Record<string, unknown>[] =>
    Array.isArray(groups[kind]) ? (groups[kind] as Record<string, unknown>[]) : [];
  const said = (answer as { pairs?: Record<string, unknown>[] } | null)?.pairs ?? [];
  const at = (m: Record<string, unknown>) => resolveCitation(b.blocks, { h: str(m["h"]), quote: str(m["quote"]) });
  const edits = new Map<Record<string, unknown>, Record<string, unknown>>();
  pairs.forEach((p, i) => {
    const s = said.find((x) => x["pair"] === `p${i + 1}`);
    if (s?.["same"] !== true) return;
    const shown = at(s);
    const read = mentionsOf(p.kind)
      .filter((m) => str(m?.["name"]).trim() === p.name)
      .flatMap((m) => {
        const r = at(m);
        return "error" in r ? [] : [{ m, r }];
      })
      .sort((x, y) => comparePoints(x.r.endPoint, y.r.endPoint));
    const [use, next] = read;
    if ("error" in shown || !use || edits.has(use.m)) return;
    const link = { ...use.m, aliasOf: p.like };
    if (comparePoints(shown.endPoint, use.r.endPoint) <= 0) return edits.set(use.m, link);
    // The words that show it run on past the name: the alias is learned at their end, before any other use.
    const around =
      comparePoints(shown.startPoint, use.r.startPoint) <= 0 &&
      shown.end.blockId === use.r.end.blockId &&
      (!next || comparePoints(next.r.endPoint, shown.endPoint) >= 0);
    if (around) edits.set(use.m, { ...link, h: s["h"], quote: s["quote"] });
  });
  const mentions = Object.fromEntries(
    Object.entries(groups).map(([kind, list]) => [
      kind,
      Array.isArray(list) ? mentionsOf(kind).map((m) => edits.get(m) ?? m) : list,
    ]),
  );
  return { ...(first as object), mentions };
}

/** Changes when the same-person question or how its answer is taken changes. */
export const samePromptVersion = "same-2";
/** Pairs one same-person question may ask about; the pairs named closest together go first. */
const maxSamePairs = 40;

/** A name of a person and where the reader learns that it is theirs. */
export interface SameName {
  text: string;
  learned: Point;
}

/**
 * The names a text uses for a person. A description with no name in it ("the doctor") may be somebody else
 * here, so it counts only for a person who has no other name.
 */
function namesIn(names: readonly SameName[], texts: readonly string[]): { names: SameName[]; at: number[] } {
  const proper = names.filter((n) => /\p{Lu}/u.test(n.text));
  const used = new Set<SameName>();
  const at = new Set<number>();
  for (const n of proper.length ? proper : names) {
    const t = normaliseTerm(n.text);
    if (!t) continue;
    texts.forEach((x, i) => {
      if (!x.includes(` ${t} `)) return;
      used.add(n);
      at.add(i);
    });
  }
  return { names: [...used], at: [...at].sort((a, b) => a - b) };
}

/** Blocks as namesIn compares them. */
const nameTexts = (blocks: readonly StepBlock[]): string[] => blocks.map((b) => ` ${normaliseTerm(b.text)} `);

/** The smallest distance between two sorted lists of block positions, in one walk along both. */
function nearest(a: readonly number[], b: readonly number[]): number {
  let near = Infinity;
  for (let i = 0, j = 0; i < a.length && j < b.length && near > 0;) {
    near = Math.min(near, Math.abs(a[i]! - b[j]!));
    if (a[i]! < b[j]!) i++;
    else j++;
  }
  return near;
}

/**
 * The pairs of people a text names together, closest first, without those already known to be one. A pair
 * the registry pass `claimed` to be one in this text goes first, even if the text names only one of them.
 */
export function samePairs(
  people: readonly SamePerson[],
  blocks: readonly StepBlock[],
  linked: (a: string, b: string) => boolean,
  claimed: (a: string, b: string) => boolean = () => false,
): SameBundle["pairs"] {
  const texts = nameTexts(blocks);
  const here = people.map((e) => ({ e, ...namesIn(e.names, texts) }));
  const person = (x: (typeof here)[number]): SamePerson => ({
    id: x.e.id,
    names: x.names.length ? x.names : x.e.names,
    firstSeen: x.e.firstSeen,
  });
  const found: { a: (typeof here)[number]; b: (typeof here)[number]; near: number }[] = [];
  here.forEach((x, i) => {
    for (const y of here.slice(i + 1)) {
      if (linked(x.e.id, y.e.id)) continue;
      const claim = claimed(x.e.id, y.e.id);
      if (!claim && !(x.names.length && y.names.length)) continue;
      const near = claim ? -1 : nearest(x.at, y.at);
      found.push({ a: x, b: y, near });
    }
  });
  return found
    .sort((x, y) => x.near - y.near)
    .slice(0, maxSamePairs)
    .map(({ a, b }, i) => ({ p: `p${i + 1}`, a: person(a), b: person(b) }));
}

/** The same-person question over some of a step's blocks, each person by the names those blocks use. */
export function sameParts(blocks: readonly StepBlock[], pairs: SameBundle["pairs"], again = false): Part[] {
  const texts = nameTexts(blocks);
  const say = (x: SamePerson): string => {
    const [first, ...rest] = namesIn(x.names, texts).names.map((n) => n.text);
    return rest.length ? `${first} (also ${rest.join(", ")})` : (first ?? x.names[0]!.text);
  };
  return [
    {
      kind: "system",
      cacheable: true,
      text:
        `${rules}\nEach pair below names two people of this passage. For each pair answer: does this passage itself ` +
        "state or plainly show that they are one and the same person? The passage may show it in steps: it may call " +
        'somebody only "he" or "the stranger", say who that is in another sentence, or show one of the two turning ' +
        "into the other. Put its sentences together before you answer. A suspicion, a hint, a likeness or a " +
        "connection between two people is not enough. For a yes, give the block where the passage first makes it " +
        "plain and quote the exact words there that show it. Answer every pair.",
    },
    { kind: "user", text: textPart(blocks) },
    { kind: "user", text: pairs.map((x) => `${x.p}: ${say(x.a)} | ${say(x.b)}`).join("\n") },
    ...(again
      ? [
          {
            kind: "user" as const,
            text: "Your previous answer quoted words that are not in the block it named. Copy each quote exactly.",
          },
        ]
      : []),
  ];
}

/** A same-person answer: the pair, its evidence, and whether the text up to that evidence alone says so. */
export interface SameAnswer {
  pair: string;
  h: string;
  quote: string;
  confirmed: boolean;
}

/**
 * Asks the same-person question, then checks where the answer is learned (B4): a yes is asked again with
 * the text cut off after the block it quotes, so a link is never placed on words that only a later
 * paragraph explains. `ask` makes one call and returns the pairs' answers.
 */
export async function askSame(
  b: SameBundle,
  ask: (parts: Part[]) => Promise<Record<string, unknown>[]>,
): Promise<{ pairs: SameAnswer[] }> {
  const yes = (list: readonly Record<string, unknown>[], pairs: SameBundle["pairs"]): Record<string, unknown>[] =>
    pairs.flatMap((x) => list.filter((a) => a["pair"] === x.p && a["same"] === true).slice(0, 1));
  const resolves = (a: Record<string, unknown>): boolean =>
    !("error" in resolveCitation(b.blocks, { h: str(a["h"]), quote: str(a["quote"]) }));
  let said = yes(await ask(sameParts(b.blocks, b.pairs)), b.pairs);
  const misquoted = b.pairs.filter((x) => said.some((a) => a["pair"] === x.p && !resolves(a)));
  if (misquoted.length) {
    const second = yes(await ask(sameParts(b.blocks, misquoted, true)), misquoted);
    said = [...said.filter(resolves), ...second];
  }
  const out: SameAnswer[] = [];
  const byBlock = new Map<string, Record<string, unknown>[]>();
  for (const a of said) byBlock.set(str(a["h"]), [...(byBlock.get(str(a["h"])) ?? []), a]);
  for (const [h, answers] of byBlock) {
    const at = b.blocks.findIndex((x) => x.h === h);
    const block = b.blocks[at];
    // What a reader who has got this far has read; of its own unit only, where the text has units (D28).
    const upTo = b.blocks.slice(0, at + 1).filter((x) => x.unitId === block?.unitId);
    // Each person only by names already learned as theirs there: a name the text gives them later would
    // tell the model what this question is meant to find out.
    const end: Point = { seq: block?.seq ?? -1, offset: block?.text.length ?? 0 };
    const then = (x: SamePerson): SamePerson => ({
      ...x,
      names: x.names.filter((n) => comparePoints(n.learned, end) <= 0),
    });
    const read = nameTexts(upTo);
    const known = (x: SamePerson): boolean => namesIn(x.names, read).names.length > 0;
    const pairs = b.pairs
      .filter((x) => answers.some((a) => a["pair"] === x.p))
      .map((x) => ({ p: x.p, a: then(x.a), b: then(x.b) }))
      .filter((x) => known(x.a) && known(x.b));
    const whole = upTo.length === b.blocks.length;
    const held = whole || !pairs.length ? [] : yes(await ask(sameParts(upTo, pairs)), pairs);
    for (const a of answers)
      out.push({
        pair: str(a["pair"]),
        h,
        quote: str(a["quote"]),
        confirmed: whole || held.some((x) => x["pair"] === a["pair"]),
      });
  }
  return { pairs: out };
}

/**
 * Same-as links from the answer (ING-31). A yes needs a quote found in its block. It is learned there when
 * the text up to that block says so by itself, otherwise at the end of the step's text: later is safe,
 * earlier would give the reveal away. An unconfirmed yes from text of several units is dropped, since it
 * may rest on a unit the reader has not reached.
 */
export function validateSame(b: SameBundle, raw: unknown): Outcome<{ ops: RegistryOp[]; rejected: Rejection[] }> {
  const list = (raw as { pairs?: unknown } | null)?.pairs;
  const ops: RegistryOp[] = [];
  const rejected: Rejection[] = [];
  const last = b.blocks.at(-1)!;
  for (const a of Array.isArray(list) ? (list as Record<string, unknown>[]) : []) {
    const pair = b.pairs.find((x) => x.p === a?.["pair"]);
    if (!pair) continue;
    const r = resolveCitation(b.blocks, { h: str(a["h"]), quote: str(a["quote"]) });
    if ("error" in r) {
      rejected.push({ item: pair.p, rule: "citations", detail: r.error });
      continue;
    }
    const block = b.blocks.find((x) => x.blockId === r.end.blockId)!;
    const end: Point = { seq: block.seq, offset: block.text.length };
    const met = [pair.a, pair.b].every((x) => comparePoints(x.firstSeen, end) <= 0);
    const link = { op: "same-as" as const, a: pair.a.id, b: pair.b.id, at: rangeOf(r) };
    if (a["confirmed"] === true && met) ops.push({ ...link, point: r.endPoint });
    else if (b.blocks.some((x) => x.unitId !== block.unitId))
      rejected.push({ item: pair.p, rule: "support", detail: "may rest on text in another unit" });
    else
      ops.push({
        ...link,
        learned: { blockId: last.blockId, offset: last.text.length },
        point: { seq: last.seq, offset: last.text.length },
      });
  }
  return { status: "accepted", stored: { ops, rejected }, rejected, hint: [] };
}

/** The request parts for a bundle: stable rules and instructions first (cacheable), then the text. */
export function requestParts(b: Bundle, hint?: string[]): Part[] {
  const parts: Part[] = [];
  const again = hint?.length
    ? [
        {
          kind: "user" as const,
          text: `Your previous answer used these names or terms, which the text has not introduced by that point: ${hint.join(", ")}. Answer again without them.`,
        },
      ]
    : [];
  switch (b.kind) {
    case "registry":
      parts.push(
        {
          kind: "system",
          cacheable: true,
          text: `${rules}\nList the named entities that appear in the text below, in reading order, by kind: ${b.entityKinds.map((k) => `${k.kind} (${k.description})`).join("; ")}. ${b.instructions}`,
        },
        { kind: "context", text: registryPart(b.registry) },
        { kind: "user", text: textPart(b.blocks) },
      );
      break;
    case "local":
    case "progressive":
      parts.push(
        {
          kind: "system",
          cacheable: true,
          text: `${rules}\n${b.instructions}\nFact types: ${b.factTypes.map((t) => `${t.type}: ${t.description}`).join("; ")}.${
            b.answerKeys
              ? " Give every item a key (c1, c2, ...); an item that builds on an earlier item of this answer names it by its key, and an earlier fact by its handle."
              : ""
          }${
            b.snapshotKinds.length
              ? ` Snapshot kinds: ${b.snapshotKinds
                  .map(
                    (k) =>
                      `${k.kind} (about ${k.subjects && k.subjects !== "book" ? "one entity, by handle" : "the book"}): ${k.description}`,
                  )
                  .join("; ")}.`
              : ""
          }`,
        },
        { kind: "context", text: registryPart(b.registry) },
      );
      if (b.snapshots.length)
        parts.push({
          kind: "context",
          text: `Previous snapshots:\n${b.snapshots.map((s) => `${s.kind} ${s.subject}: ${s.text}`).join("\n")}`,
        });
      if (b.facts.length)
        parts.push({
          kind: "context",
          text: `Known facts:\n${b.facts.map((f) => `${f.h ? `${f.h}: ` : ""}${f.type}: ${JSON.stringify(f.payload)}`).join("\n")}`,
        });
      if (b.updatable?.length)
        parts.push({
          kind: "context",
          text:
            "Earlier facts. Under updates, record each place where the text below shows a character learning one " +
            "of them (and how), or it becoming common knowledge in the story world (public); cite the block that " +
            `shows it, and record nothing else there:\n${b.updatable.map((u) => `${u.k} (${u.type}): ${u.statement}`).join("\n")}`,
        });
      parts.push({ kind: "user", text: textPart(b.blocks) });
      break;
    case "speakers":
      parts.push(
        {
          kind: "system",
          cacheable: true,
          text: `${rules}\nFor each numbered quotation, name who speaks it, from the known entities, with a confidence between 0 and 1. Leave the speaker empty when the text does not make it clear.`,
        },
        { kind: "context", text: registryPart(b.registry) },
        { kind: "context", text: textPart(b.blocks) },
        {
          kind: "user",
          text: `Quotations:\n${b.quotes
            .filter((q) => !b.again || b.again.includes(q.q))
            .map((q) => `${q.q}: ${q.text}`)
            .join("\n")}`,
        },
      );
      break;
    case "verify":
      parts.push(
        {
          kind: "system",
          cacheable: true,
          text: "For each statement, say whether the passage supports everything it states, including who holds a view: a view given to a named holder must be attributed to that holder by the text, and a person merely mentioned is not its holder; a view given to the author must be the author's own, not one the text reports. A statement that says anything the passage does not support is not supported. For a supported statement, quote as evidence every piece of the passage it rests on (a block handle and an exact short substring), including text after its citation when that is where the support is found. Only the passage can be quoted: the text before it is context. Reply with JSON only.",
        },
        ...(b.before
          ? [{ kind: "context" as const, text: `Text before the passage (context only):\n${b.before}` }]
          : []),
        { kind: "context", text: `The passage:\n${textPart(b.blocks)}` },
        {
          kind: "user",
          text: b.candidates
            .map(
              (c) =>
                `${c.id} (${c.type}): ${c.statement}${c.entities.length ? `\nNames: ${c.entities.join("; ")}` : ""}\nCited:\n${c.cited.join("\n")}`,
            )
            .join("\n\n"),
        },
      );
      break;
  }
  return [...parts, ...again];
}

// ---- Validation (the server side) -----------------------------------------------------------------

/** A hindsight lint over generated text (ING-34): terms first met after the stamp. */
export class Lint {
  private readonly matcher: Matcher;
  private readonly byId: Map<string, TermEntry>;

  constructor(terms: readonly TermEntry[], exemptions: ReadonlySet<string> = new Set()) {
    const list = terms.filter((t) => !exemptions.has(t.normalised));
    this.byId = new Map(list.map((t) => [t.id, t]));
    this.matcher = new Matcher(list.map(matchTerm));
  }

  /**
   * Terms in `text` with no occurrence in counting text at or before `stamp` (a term's presence elsewhere in
   * the step's input is not an exemption). A term inside a longer one that is in bounds is that term's
   * part, not a use of its own: "Aunt" in an introduced "Aunt Merriwen" is no hit, even where "Aunt" alone
   * (a common word, matched only capitalised mid-sentence) has not yet appeared so.
   */
  hits(texts: readonly string[], stamp: Point): string[] {
    const out = new Set<string>();
    const inBounds = (id: string): boolean => {
      const e = this.byId.get(id)!;
      return !!e.first && comparePoints(e.first, stamp) <= 0;
    };
    for (const t of texts) {
      const ms = this.matcher.scanAll(t);
      for (const m of ms) {
        if (inBounds(m.term.id)) continue;
        const covered = ms.some(
          (x) => x !== m && x.from <= m.from && x.to >= m.to && x.to - x.from > m.to - m.from && inBounds(x.term.id),
        );
        if (!covered) out.add(this.byId.get(m.term.id)!.term);
      }
    }
    return [...out].sort();
  }
}

export interface Rejection {
  item: string;
  rule:
    | "schema"
    | "citations"
    | "learned-at"
    | "entities"
    | "terms"
    | "story-time"
    | "support"
    | "speaker"
    | "registry"
    | "refs"
    | "facet"
    | "units"
    | "empty";
  detail: string;
}

export interface StoredFact {
  id: string;
  type: string;
  payload: unknown;
  entities: string[];
  citations: TextRange[];
  learned: Locator;
  learnedPoint: Point;
  composite: boolean;
  storyTime: string | null;
  knownBy: KnownByEntry[] | null;
  /** Common knowledge in the story world (data model §5). */
  common?: boolean;
  /** Needs a support verdict before it is stored (ING-25). */
  verify: boolean;
  /** Facts of the same answer this one names (PassBundle.answerKeys); cleared from it if they are not kept. */
  answerRefs?: string[];
}

export interface StoredSnapshot {
  id: string;
  kind: string;
  subjectId: string;
  asOf: Locator;
  asOfPoint: Point;
  text: string;
  citations: TextRange[];
}

export interface PassResult {
  facts: StoredFact[];
  snapshots: StoredSnapshot[];
  rejected: Rejection[];
  lintHits: string[];
}

export interface Outcome<T> {
  status: "accepted" | "regenerate" | "invalid";
  stored: T;
  rejected: Rejection[];
  hint: string[];
  message?: string;
}

function rangeOf(r: { start: Locator; end: Locator }): TextRange {
  return { start: r.start, end: r.end };
}

function itemsOf(raw: unknown, key: string): Record<string, unknown> {
  const v = raw && typeof raw === "object" ? (raw as Record<string, unknown>)[key] : undefined;
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
}

function str(v: unknown): string {
  return typeof v === "string" ? v : "";
}

/** The quotes at a payload path such as `quote` or `premises[].quote`. */
function quotesAt(payload: unknown, path: string): string[] {
  let at: unknown[] = [payload];
  for (const part of path.split(".")) {
    const key = part.replace(/\[\]$/, "");
    at = at.map((v) => (v && typeof v === "object" ? (v as Record<string, unknown>)[key] : undefined));
    if (part.endsWith("[]")) at = at.flatMap((v) => (Array.isArray(v) ? (v as unknown[]) : []));
  }
  return at.map(str).filter((q) => q.trim() !== "");
}

/**
 * Widens a citation to cover a quote that starts inside it and runs past its end: models cite the opening
 * words of a sentence and quote all of it. The citation's end only ever moves later, so the fact is served
 * later, never earlier. A quote that does not overlap a citation changes nothing.
 */
function widenToQuote(blocks: readonly StepBlock[], cited: ResolvedRange[], quote: string): void {
  cited.forEach((c, i) => {
    const r = resolveCitation(blocks, { h: blocks.find((x) => x.blockId === c.end.blockId)!.h, quote });
    if ("error" in r || comparePoints(r.startPoint, c.endPoint) >= 0 || comparePoints(r.endPoint, c.endPoint) <= 0)
      return;
    const from = comparePoints(r.startPoint, c.startPoint) < 0 ? r : c;
    cited[i] = { start: from.start, startPoint: from.startPoint, end: r.end, endPoint: r.endPoint };
  });
}

/** Too many rejections fail the step (ING-20). */
function tooMany(total: number, rejected: number, share: number): boolean {
  return total > 0 && rejected / total > share;
}

/**
 * Validates a local or progressive pass result (ING-25): schema, citations that resolve in the step's
 * input, learnedAt from the citations and at or before the horizon, entities first seen by then, no
 * future terms (lint, ING-34), valid EDTF. Facts of types marked for verification wait for a verdict.
 */
export function validatePass(
  b: PassBundle,
  raw: unknown,
  d: {
    lint: Lint;
    final: boolean;
    composite: ReadonlySet<string>;
    verify: ReadonlySet<string>;
    rejectShare: number;
    /** Per fact type, payload fields that hold fact handles (FactTypeDecl.factRefs). */
    factRefs?: ReadonlyMap<string, readonly string[]>;
    /** Per fact type, the types its fact handles may name (FactTypeDecl.refTypes); absent means any. */
    refTypes?: ReadonlyMap<string, readonly string[]>;
    /** Per fact type, payload fields that quote the text (FactTypeDecl.quoteFields). */
    quoteFields?: ReadonlyMap<string, readonly string[]>;
    /** The facet's own rules (FacetModule.check). */
    check?: (fact: { type: string; payload: unknown; entityKinds: string[]; text: string }) => string | null;
    /** An empty answer is accepted where a snapshot is required (ExtractionKind.mayAddNothing). */
    mayAddNothing?: boolean;
  },
): Outcome<PassResult> {
  const handles = new Map(b.facts.filter((f) => f.h && f.id).map((f) => [f.h!, f.id!]));
  const byId = new Map(b.facts.filter((f) => f.id).map((f) => [f.id!, f]));
  const reg = new Map(b.registry.map((e) => [e.h, e]));
  const rejected: Rejection[] = [];
  const facts: StoredFact[] = [];
  const snapshots: StoredSnapshot[] = [];
  const lintHits = new Set<string>();
  let total = 0;
  // Recorded with their reason, but no sign of a bad answer: they do not count towards a failed step.
  let uncounted = 0;
  // Keys of this answer's accepted items (PassBundle.answerKeys), and their support for linking facts.
  const keyed = new Map<string, string>();
  const keyedType = new Map<string, string>();
  const keyedSupport = new Map<string, { range: TextRange; endPoint: Point }[]>();
  const factItems = itemsOf(raw, "facts");
  for (const t of b.factTypes) {
    const list = Array.isArray(factItems[t.type]) ? (factItems[t.type] as unknown[]) : [];
    list.forEach((it, i) => {
      total++;
      const item = `${t.type}[${i}]`;
      const o = (it && typeof it === "object" ? it : {}) as Record<string, unknown>;
      if (typeof o["invalid"] === "string") return rejected.push({ item, rule: "schema", detail: o["invalid"] });
      const errs = validate(t.schema, o["payload"]);
      if (errs.length) return rejected.push({ item, rule: "schema", detail: errs.slice(0, 3).join("; ") });
      let payload: unknown = o["payload"];
      const refPaths = d.factRefs?.get(t.type) ?? [];
      const linked: { range: TextRange; endPoint: Point }[] = [];
      const answerRefs: string[] = [];
      if (refPaths.length) {
        const r = rewriteRefs(payload, refPaths, keyed.size ? new Map([...keyed, ...handles]) : handles);
        if ("error" in r) return rejected.push({ item, rule: "refs", detail: r.error });
        payload = r.value;
        const may = d.refTypes?.get(t.type);
        const wrong = may && r.ids.find((id) => !may.includes(byId.get(id)?.type ?? keyedType.get(id) ?? ""));
        if (wrong)
          return rejected.push({ item, rule: "refs", detail: `names a fact that is not a ${may.join(" or ")}` });
        for (const id of r.ids) {
          const own = keyedSupport.get(id);
          if (own) answerRefs.push(id);
          linked.push(...(own ?? byId.get(id)?.support ?? []));
        }
      }
      const cs = Array.isArray(o["citations"]) ? (o["citations"] as unknown[]) : [];
      if (cs.length === 0) return rejected.push({ item, rule: "citations", detail: "no citation" });
      const resolved: ResolvedRange[] = [];
      for (const c of cs) {
        const r = resolveCitation(b.blocks, {
          h: str((c as Record<string, unknown>)?.["h"]),
          quote: str((c as Record<string, unknown>)?.["quote"]),
        });
        if ("error" in r) return rejected.push({ item, rule: "citations", detail: r.error });
        resolved.push(r);
      }
      for (const q of (d.quoteFields?.get(t.type) ?? []).flatMap((p) => quotesAt(payload, p)))
        widenToQuote(b.blocks, resolved, q);
      const ends = resolved.map((r) => r.endPoint).sort(comparePoints);
      const composite = d.composite.has(t.type);
      // A fact served when any one citation is in bounds must not draw on two units: a reader who reached
      // one would get the other's content. Composite facts need every citation in bounds, so they may.
      if (!composite) {
        const unitOf = (r: { end: Locator }) => b.blocks.find((x) => x.blockId === r.end.blockId)?.unitId ?? "";
        if (new Set(resolved.map(unitOf)).size > 1)
          return rejected.push({ item, rule: "units", detail: "citations from more than one unit" });
      }
      // A linked fact's support is this fact's support too: the stamp is never before what it rests on.
      const own = composite ? ends[ends.length - 1]! : ends[0]!;
      const learned = linked.reduce((m, x) => (comparePoints(x.endPoint, m) > 0 ? x.endPoint : m), own);
      const learnedRange =
        resolved.find((r) => comparePoints(r.endPoint, learned) === 0) ??
        linked.find((x) => comparePoints(x.endPoint, learned) === 0)!.range;
      if (comparePoints(learned, b.horizon) > 0)
        return rejected.push({ item, rule: "learned-at", detail: "after the step's input horizon" });
      const ents: string[] = [];
      for (const h of Array.isArray(o["entities"]) ? (o["entities"] as unknown[]) : []) {
        const e = reg.get(str(h));
        if (!e) return rejected.push({ item, rule: "entities", detail: `unknown entity ${str(h)}` });
        if (comparePoints(e.firstSeen, learned) > 0)
          return rejected.push({ item, rule: "entities", detail: `${e.h} is first seen after the fact is learned` });
        ents.push(e.id);
      }
      // Entity references in the payload (FIC-D3): handles become ids, each first seen by the stamp. Runs on
      // the payload after fact handles were rewritten (M21 factRefs), so both kinds of reference resolve.
      if (t.entityFields?.length && payload && typeof payload === "object") {
        const p = { ...(payload as Record<string, unknown>) };
        for (const f of t.entityFields) {
          const v = p[f];
          if (v === undefined) continue;
          const one = (h: unknown): string | Rejection => {
            const e = reg.get(str(h).trim());
            if (!e) return { item, rule: "entities", detail: `unknown entity ${str(h)} in ${f}` };
            if (comparePoints(e.firstSeen, learned) > 0)
              return { item, rule: "entities", detail: `${e.h} in ${f} is first seen after the fact is learned` };
            return e.id;
          };
          if (Array.isArray(v)) {
            const ids: string[] = [];
            for (const h of v) {
              const r = one(h);
              if (typeof r !== "string") return rejected.push(r);
              if (!ids.includes(r)) ids.push(r);
            }
            p[f] = ids;
          } else if (str(v).trim() === "") p[f] = "";
          else {
            const r = one(v);
            if (typeof r !== "string") return rejected.push(r);
            p[f] = r;
          }
          for (const id of Array.isArray(p[f]) ? (p[f] as string[]) : [p[f] as string])
            if (id && !ents.includes(id)) ents.push(id);
        }
        payload = p;
      }
      let knownBy: StoredFact["knownBy"] = null;
      if (t.knownBy && Array.isArray(o["knownBy"])) {
        knownBy = [];
        for (const k of o["knownBy"] as Record<string, unknown>[]) {
          const e = reg.get(str(k["entity"]));
          const r = resolveCitation(b.blocks, { h: str(k["h"]), quote: str(k["quote"]) });
          if (!e || "error" in r) return rejected.push({ item, rule: "entities", detail: "knownBy does not resolve" });
          if (comparePoints(e.firstSeen, r.endPoint) > 0)
            return rejected.push({ item, rule: "entities", detail: "knownBy entity is first seen later" });
          const mode = str(k["mode"]);
          if (t.knownByModes?.length && !t.knownByModes.includes(mode))
            return rejected.push({ item, rule: "schema", detail: `knownBy mode ${mode || "(none)"} is not declared` });
          // The reader learns that the character knows no earlier than the fact itself (fiction §4.2).
          const at = comparePoints(r.endPoint, learned) >= 0 ? r.end : learnedRange.end;
          knownBy.push({
            entityId: e.id,
            learnedAt: at,
            ...(mode ? { mode } : {}),
            citation: rangeOf(r),
          });
        }
      }
      if (d.check) {
        // The facet checks quotes against the fact's own support only: each cited block up to the end of
        // its citation, for citations at or before the stamp. Text later in the window, even in the same
        // paragraph, is not the fact's to quote.
        const support = resolved
          .filter((r) => comparePoints(r.endPoint, learned) <= 0)
          .map((r) => b.blocks.find((x) => x.blockId === r.end.blockId)!.text.slice(0, r.end.offset))
          .join("\n");
        const why = d.check({
          type: t.type,
          payload: o["payload"],
          entityKinds: (Array.isArray(o["entities"]) ? (o["entities"] as unknown[]) : []).map(
            (h) => reg.get(str(h))?.kind ?? "",
          ),
          text: support,
        });
        if (why) return rejected.push({ item, rule: "facet", detail: why });
      }
      const storyTime = t.storyTime ? str(o["storyTime"]) || null : null;
      if (storyTime && !isEdtf(storyTime)) return rejected.push({ item, rule: "story-time", detail: "not valid EDTF" });
      const hits = d.lint.hits(payloadStrings(payload), learned);
      if (hits.length) {
        for (const h of hits) lintHits.add(h);
        if (d.final)
          return rejected.push({
            item,
            rule: "terms",
            detail: `names what the text has not yet introduced: ${hits.join(", ")}`,
          });
      }
      const citations = [...resolved.map(rangeOf), ...linked.map((x) => x.range)];
      const id = `fct_${hashOf([b.facet, t.type, payload, citations]).slice(0, 24)}`;
      // A key names this item for later items of the answer; a key that is a known fact's handle is ignored.
      const key = b.answerKeys ? str(o["key"]).trim() : "";
      if (key && !handles.has(key) && !keyed.has(key)) {
        keyed.set(key, id);
        keyedType.set(id, t.type);
        keyedSupport.set(id, [
          ...resolved
            .filter((r) => comparePoints(r.endPoint, learned) <= 0)
            .map((r) => ({ range: rangeOf(r), endPoint: r.endPoint })),
          ...linked,
        ]);
      }
      facts.push({
        id,
        type: t.type,
        payload,
        entities: ents,
        citations,
        learned: learnedRange.end,
        learnedPoint: learned,
        composite,
        storyTime,
        knownBy,
        ...(t.common && o["common"] === true ? { common: true } : {}),
        verify: d.verify.has(t.type),
        ...(answerRefs.length ? { answerRefs } : {}),
      });
    });
  }
  // Knowledge updates (data model §5): an earlier fact by handle, who learns it and how, or "public".
  const ups = raw && typeof raw === "object" ? (raw as Record<string, unknown>)["updates"] : undefined;
  const byK = new Map((b.updatable ?? []).map((u) => [u.k, u]));
  for (const [i, u] of (b.updates && Array.isArray(ups) ? (ups as Record<string, unknown>[]) : []).entries()) {
    total++;
    const item = `update[${i}]`;
    const target = byK.get(str(u?.["fact"]));
    if (!target) {
      rejected.push({ item, rule: "schema", detail: `unknown fact ${str(u?.["fact"])}` });
      continue;
    }
    const r = resolveCitation(b.blocks, { h: str(u["h"]), quote: str(u["quote"]) });
    if ("error" in r) {
      rejected.push({ item, rule: "citations", detail: r.error });
      continue;
    }
    if (comparePoints(r.endPoint, b.horizon) > 0) {
      rejected.push({ item, rule: "learned-at", detail: "after the step's input horizon" });
      continue;
    }
    if (comparePoints(r.endPoint, target.learnedPoint) < 0) {
      // The fact's own pass already recorded who knew it from the start (knownBy): this repeats it, so it is
      // left out without counting towards a failed step.
      total--;
      uncounted++;
      rejected.push({ item, rule: "learned-at", detail: "before the reader learns the fact" });
      continue;
    }
    const ents: string[] = [];
    let bad: string | null = null;
    for (const h of Array.isArray(u["entities"]) ? (u["entities"] as unknown[]) : []) {
      const e = reg.get(str(h));
      if (!e) bad = `unknown entity ${str(h)}`;
      else if (comparePoints(e.firstSeen, r.endPoint) > 0) bad = `${e.h} is first seen later`;
      else if (!ents.includes(e.id)) ents.push(e.id);
    }
    const mode = str(u["mode"]);
    const isPublic = u["public"] === true;
    if (!bad && ents.length && target.modes.length && !target.modes.includes(mode))
      bad = `knownBy mode ${mode || "(none)"} is not declared`;
    if (!bad && ents.length === 0 && !isPublic) bad = "names no one and is not public";
    if (bad) {
      rejected.push({ item, rule: bad.includes("mode") ? "schema" : "entities", detail: bad });
      continue;
    }
    const payload = {
      factId: target.id,
      entityIds: ents,
      ...(ents.length && mode ? { mode } : {}),
      public: isPublic,
      about: target.template,
    };
    const citations = [rangeOf(r)];
    facts.push({
      id: `fct_${hashOf([b.facet, b.updates!.type, payload, citations]).slice(0, 24)}`,
      type: b.updates!.type,
      payload,
      entities: ents,
      citations,
      learned: r.end,
      learnedPoint: r.endPoint,
      composite: false,
      storyTime: null,
      knownBy: null,
      verify: b.updates!.verify,
    });
  }
  const snaps = raw && typeof raw === "object" ? (raw as Record<string, unknown>)["snapshots"] : undefined;
  for (const [i, s] of (Array.isArray(snaps) ? (snaps as Record<string, unknown>[]) : []).entries()) {
    total++;
    const item = `snapshot[${i}]`;
    if (typeof s?.["invalid"] === "string") {
      rejected.push({ item, rule: "schema", detail: s["invalid"] });
      continue;
    }
    const kind = str(s?.["kind"]);
    if (!b.snapshotKinds.some((k) => k.kind === kind)) {
      rejected.push({ item, rule: "schema", detail: "unknown snapshot kind" });
      continue;
    }
    const subject = str(s["subject"]);
    const subjectId = subject === "book" ? "book" : reg.get(subject)?.id;
    if (!subjectId) {
      rejected.push({ item, rule: "entities", detail: `unknown subject ${subject}` });
      continue;
    }
    // The subject must be what the kind is about: the book, or an entity of the declared kinds.
    const about = b.snapshotKinds.find((k) => k.kind === kind)!.subjects ?? "book";
    const fits =
      about === "book"
        ? subjectId === "book"
        : subjectId !== "book" && about.entityKinds.includes(reg.get(subject)!.kind);
    if (!fits) {
      rejected.push({ item, rule: "entities", detail: `${kind} is not about ${subject}` });
      continue;
    }
    // An entity subject is first seen by the snapshot's point (it is learned at the step's end).
    if (subjectId !== "book" && comparePoints(reg.get(subject)!.firstSeen, b.horizon) > 0) {
      rejected.push({ item, rule: "entities", detail: `${subject} is first seen after the snapshot` });
      continue;
    }
    // A snapshot's point is the step's horizon whatever it cites, so a misquoted citation is dropped, never
    // stored; when fewer than half of them resolve the snapshot is not trusted and goes too.
    const given = Array.isArray(s["citations"]) ? (s["citations"] as Record<string, unknown>[]) : [];
    const cs: TextRange[] = [];
    const unresolved: string[] = [];
    for (const c of given) {
      const r = resolveCitation(b.blocks, { h: str(c["h"]), quote: str(c["quote"]) });
      if ("error" in r) unresolved.push(r.error);
      else cs.push(rangeOf(r));
    }
    if (cs.length < given.length / 2) {
      rejected.push({ item, rule: "citations", detail: unresolved[0]! });
      continue;
    }
    for (const detail of unresolved) {
      uncounted++;
      rejected.push({ item: `${item} citation`, rule: "citations", detail });
    }
    const hits = d.lint.hits([str(s["text"])], b.horizon);
    if (hits.length) {
      for (const h of hits) lintHits.add(h);
      if (d.final) {
        rejected.push({
          item,
          rule: "terms",
          detail: `names what the text has not yet introduced: ${hits.join(", ")}`,
        });
        continue;
      }
    }
    const last = b.blocks[b.blocks.length - 1]!;
    snapshots.push({
      id: `snp_${hashOf([b.facet, kind, subjectId, last.blockId]).slice(0, 24)}`,
      kind,
      subjectId,
      asOf: { blockId: last.blockId, offset: last.text.length },
      asOfPoint: b.horizon,
      text: str(s["text"]),
      citations: cs,
    });
  }
  const stored = { facts, snapshots, rejected, lintHits: [...lintHits].sort() };
  if (lintHits.size && !d.final) return { status: "regenerate", stored, rejected, hint: [...lintHits].sort() };
  if (b.snapshotRequired && !snapshots.some((x) => x.subjectId === "book")) {
    // Only a truly empty answer says that the window adds nothing: a wrong key or a rejected item does not.
    const o = (raw ?? {}) as Record<string, unknown>;
    const lists = o["facts"] && typeof o["facts"] === "object" ? Object.values(o["facts"]) : [o["facts"]];
    const empty = [...lists, o["snapshots"]].every((x) => Array.isArray(x) && x.length === 0);
    if (d.mayAddNothing && empty) {
      rejected.push({ item: "snapshot", rule: "empty", detail: "the passage adds nothing, so it has no snapshot" });
      return { status: "accepted", stored, rejected, hint: [] };
    }
    return { status: "invalid", stored, rejected, hint: [], message: "the step returned no valid book snapshot" };
  }
  if (tooMany(total, rejected.length - uncounted, d.rejectShare))
    return {
      status: "invalid",
      stored,
      rejected,
      hint: [],
      message: `${rejected.length} of ${total} items were rejected`,
    };
  return { status: "accepted", stored, rejected, hint: [] };
}

/** Validates a registry step and resolves its mentions to registry outcomes (ING-27 to ING-31). */
export function validateRegistry(
  b: RegistryBundle,
  raw: unknown,
  d: { lint: Lint; final: boolean; rejectShare: number },
): Outcome<{ ops: RegistryOp[]; payloads: Record<string, unknown>; rejected: Rejection[] }> {
  const rejected: Rejection[] = [];
  const mentions: Mention[] = [];
  const payloads: Record<string, unknown> = {};
  const lintHits = new Set<string>();
  const byH = new Map(b.registry.map((e) => [e.h, e]));
  const ref = (v: unknown): string | null => {
    const s = str(v).trim();
    if (!s) return null;
    return byH.get(s)?.id ?? s;
  };
  let total = 0;
  const groups = itemsOf(raw, "mentions");
  for (const k of b.entityKinds) {
    const list = Array.isArray(groups[k.kind]) ? (groups[k.kind] as Record<string, unknown>[]) : [];
    list.forEach((m, i) => {
      total++;
      const item = `${k.kind}[${i}]`;
      const name = str(m?.["name"]).trim();
      const r = resolveCitation(b.blocks, { h: str(m?.["h"]), quote: str(m?.["quote"]) });
      if (!name) return rejected.push({ item, rule: "registry", detail: "no name" });
      if ("error" in r) return rejected.push({ item, rule: "citations", detail: r.error });
      // The name itself must be in the cited text: a registry entry stands on where it is read.
      const block = b.blocks.find((x) => x.blockId === r.start.blockId)!;
      const cited = block.text.slice(r.start.offset, r.end.offset);
      if (!normaliseTerm(cited).includes(normaliseTerm(name)))
        return rejected.push({ item, rule: "citations", detail: "the quote does not contain the name" });
      if (k.payloadSchema && m["payload"] !== undefined) {
        const errs = validate(k.payloadSchema, m["payload"]);
        if (errs.length) return rejected.push({ item, rule: "schema", detail: errs.slice(0, 3).join("; ") });
        const hits = d.lint.hits(payloadStrings(m["payload"]), r.endPoint);
        if (hits.length) {
          for (const h of hits) lintHits.add(h);
          if (d.final) return rejected.push({ item, rule: "terms", detail: hits.join(", ") });
        }
        payloads[`${k.kind}\u0000${normaliseTerm(name)}`] = m["payload"];
      }
      mentions.push({
        name,
        kind: k.kind,
        at: rangeOf(r),
        point: r.endPoint,
        present: m["present"] === true,
        unitId: block.unitId ?? null,
        aliasOf: ref(m["aliasOf"]),
        sameAs: ref(m["sameAs"]),
      });
    });
  }
  mentions.sort((x, y) => comparePoints(x.point, y.point));
  const known: KnownEntity[] = b.registry.map((e) => ({ id: e.id, kind: e.kind, name: e.name, aliases: e.aliases }));
  const people = new Set(b.entityKinds.filter((k) => k.people).map((k) => k.kind));
  const r = resolveMentions({ bookId: b.bookId, facet: b.facet, lang: b.lang, people }, known, mentions);
  for (const x of r.rejected) rejected.push({ item: x.name, rule: "registry", detail: x.rule });
  const stored = { ops: r.ops, payloads, rejected };
  if (lintHits.size && !d.final) return { status: "regenerate", stored, rejected, hint: [...lintHits].sort() };
  const alike = r.alike.filter((a) => people.has(a.kind));
  if (alike.length && !d.final && !tooMany(total, rejected.length, d.rejectShare))
    return { status: "regenerate", stored, rejected, hint: alike.map(alikeHint) };
  if (tooMany(total, rejected.length, d.rejectShare))
    return {
      status: "invalid",
      stored,
      rejected,
      hint: [],
      message: `${rejected.length} of ${total} mentions were rejected`,
    };
  return { status: "accepted", stored, rejected, hint: [] };
}

export interface StoredQuote {
  id: string;
  quote: DetectedQuote;
  speaker: string | null;
  learned: Locator;
  learnedPoint: Point;
  /** The model's confidence in the speaker, when one was kept. */
  confidence?: number;
  /** Whether the text names the speaker (a cited attribution) rather than the model inferring it. */
  explicit?: boolean;
}

/** Speaker assignments, verified (ING-33). Returns the quotes to ask again when not final. */
export function validateSpeakers(
  b: SpeakersBundle,
  quotes: readonly DetectedQuote[],
  raw: unknown,
  d: { final: boolean },
): Outcome<{ quotes: StoredQuote[] }> {
  const reg = new Map(b.registry.map((e) => [e.h, e]));
  const list = raw && typeof raw === "object" ? (raw as Record<string, unknown>)["speakers"] : undefined;
  const items = Array.isArray(list) ? (list as Record<string, unknown>[]) : [];
  const assigned = items.map((s) => {
    const ev =
      str(s["h"]) && str(s["quote"]) ? resolveCitation(b.blocks, { h: str(s["h"]), quote: str(s["quote"]) }) : null;
    return {
      q: str(s["q"]),
      entityId: reg.get(str(s["speaker"]))?.id ?? null,
      confidence: typeof s["confidence"] === "number" ? s["confidence"] : 0,
      evidence: ev && !("error" in ev) ? ev.endPoint : null,
      evidenceLoc: ev && !("error" in ev) ? ev.end : null,
      evidenceText: ev && !("error" in ev) ? str(s["quote"]) : "",
    };
  });
  // Explicit attribution means the cited evidence names the speaker ("said Haske"), by a name or alias
  // the reader has met; any other evidence makes it inferred (fiction §4.2).
  const names = (id: string): string[] => {
    const e = b.registry.find((x) => x.id === id);
    return e ? [e.name, ...e.aliases].map((n) => normaliseTerm(n)).filter((n) => n !== "") : [];
  };
  const namesSpeaker = (a: { entityId: string | null; evidenceText: string }): boolean => {
    if (!a.entityId || !a.evidenceText) return false;
    const t = ` ${normaliseTerm(a.evidenceText)} `;
    return names(a.entityId).some((n) => t.includes(` ${n} `));
  };
  const entities = b.registry.map((e) => ({ id: e.id, names: [e.name, ...e.aliases], firstSeen: e.firstSeen }));
  const bad = checkSpeakers(b.blocks, quotes, assigned, entities);
  const asked = b.again ? new Set(b.again) : null;
  const flagged = [...bad].filter((q) => !asked || asked.has(q));
  if (flagged.length && !d.final) return { status: "regenerate", stored: { quotes: [] }, rejected: [], hint: flagged };
  const rejected: Rejection[] = flagged.map((q) => ({ item: q, rule: "speaker", detail: "kept without a speaker" }));
  const stored: StoredQuote[] = quotes.map((q) => {
    const a = assigned.find((x) => x.q === q.q);
    const last = q.parts[q.parts.length - 1]!;
    const end: Point = { seq: last.seq, offset: last.end };
    const endLoc: Locator = { blockId: last.blockId, offset: last.end };
    const ok = a && a.entityId && !bad.has(q.q);
    const later = ok && a.evidence && comparePoints(a.evidence, end) > 0;
    return {
      id: `qte_${hashOf([b.facet, q.parts]).slice(0, 24)}`,
      quote: q,
      speaker: ok ? a.entityId : null,
      learned: later ? a.evidenceLoc! : endLoc,
      learnedPoint: later ? a.evidence! : end,
      ...(ok ? { confidence: a.confidence, explicit: a.evidence !== null && namesSpeaker(a) } : {}),
    };
  });
  return { status: "accepted", stored: { quotes: stored }, rejected, hint: [] };
}

export interface Verdict {
  supported: boolean;
  /** The quoted support, resolved in the window, latest last (empty when unsupported). */
  evidence: { range: TextRange; endPoint: Point; unitId: string }[];
  /** Why an answer of "supported" was not taken. */
  reason?: string;
}

/**
 * Support verdicts (ING-25, ING-26, D28). A candidate is supported only with a `supported: true` verdict
 * whose evidence quotes resolve in the window, at least one of them; one quote that does not resolve
 * makes the whole verdict unsupported, since the stamp could not cover what the verifier relied on.
 */
export function validateVerify(b: VerifyBundle, raw: unknown): Record<string, Verdict> {
  const list = raw && typeof raw === "object" ? (raw as Record<string, unknown>)["verdicts"] : undefined;
  const out: Record<string, Verdict> = {};
  for (const c of b.candidates) out[c.id] = { supported: false, evidence: [] };
  for (const v of Array.isArray(list) ? (list as Record<string, unknown>[]) : []) {
    const id = str(v["id"]);
    if (!(id in out) || v["supported"] !== true) continue;
    const ev: Verdict["evidence"] = [];
    let reason: string | undefined;
    for (const e of Array.isArray(v["evidence"]) ? (v["evidence"] as Record<string, unknown>[]) : []) {
      const r = resolveCitation(b.blocks, { h: str(e?.["h"]), quote: str(e?.["quote"]) });
      if ("error" in r) {
        reason = `evidence: ${r.error}`;
        break;
      }
      ev.push({
        range: rangeOf(r),
        endPoint: r.endPoint,
        unitId: b.blocks.find((x) => x.blockId === r.end.blockId)?.unitId ?? "",
      });
    }
    if (!reason && ev.length === 0) reason = "no evidence quoted";
    out[id] = reason
      ? { supported: false, evidence: [], reason }
      : { supported: true, evidence: ev.sort((a, c) => comparePoints(a.endPoint, c.endPoint)) };
  }
  return out;
}

/**
 * Rewrites fact handles at the given payload paths (`premises[].claimId`, `target`) to fact ids. An empty
 * value stays empty; a handle the step was not given is an error.
 */
export function rewriteRefs(
  payload: unknown,
  paths: readonly string[],
  handles: ReadonlyMap<string, string>,
): { value: unknown; ids: string[] } | { error: string } {
  const value = structuredClone(payload);
  const ids: string[] = [];
  let error: string | null = null;
  const walk = (node: unknown, parts: string[]): void => {
    if (error || node === null || typeof node !== "object") return;
    const [head, ...rest] = parts;
    if (!head) return;
    const arr = head.endsWith("[]");
    const key = arr ? head.slice(0, -2) : head;
    const rec = node as Record<string, unknown>;
    if (arr) {
      if (Array.isArray(rec[key])) for (const x of rec[key] as unknown[]) walk(x, rest);
      return;
    }
    if (rest.length) return walk(rec[key], rest);
    const h = rec[key];
    if (typeof h !== "string" || h === "") return;
    const id = handles.get(h);
    if (!id) error = `${key} names ${h}, which is not a fact this step was given`;
    else {
      rec[key] = id;
      ids.push(id);
    }
  };
  for (const p of paths) walk(value, p.split("."));
  return error ? { error } : { value, ids };
}
