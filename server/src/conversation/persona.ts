// SPDX-License-Identifier: AGPL-3.0-only
// Persona instructions (CONV-3, CONV-D5): composed from versioned templates held as data under
// server/prompts/, never from per-book or per-character text (CONV-4). The composition is the base rules,
// the boundary statement in reader terms, the identity template, the stance template, the outside
// knowledge rule and the policy clauses the voice's flags choose. The result goes to context assembly as
// its rules layer, so there is one model input and one trace; the template set version is recorded on
// each turn.
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import type { Rules } from "../context/assemble.ts";

/** The repository's templates. */
export const defaultPromptsDir = path.resolve(import.meta.dirname, "../../prompts");

/**
 * Template sources by name. Later directories are fallbacks: the eval harness puts a local corpus's
 * overrides first (QA-40a). Read on every use, so a tuning edit needs no restart.
 */
export class Templates {
  private readonly dirs: readonly string[];
  constructor(dirs: readonly string[] = [defaultPromptsDir]) {
    this.dirs = dirs;
  }

  private file(name: string): string | null {
    if (!/^[a-z][a-z0-9-]*$/.test(name)) return null;
    for (const d of this.dirs) {
      const f = path.join(d, `${name}.md`);
      if (existsSync(f)) return f;
    }
    return null;
  }

  has(name: string): boolean {
    return this.file(name) !== null;
  }

  render(name: string, vars: Record<string, string>): Rules {
    const file = this.file(name);
    if (!file) throw new Error(`no template ${name}`);
    const source = readFileSync(file, "utf8").replace(/^<!--[\s\S]*?-->\s*/, "");
    const text = source
      .replace(/\{\{(\w+)\}\}/g, (_, k: string) => {
        const v = vars[k];
        if (v === undefined) throw new Error(`template ${name} uses {{${k}}}, which is not provided`);
        return v;
      })
      .trim();
    return { text, templates: [{ name, sha: createHash("sha256").update(source).digest("hex").slice(0, 12) }] };
  }
}

export function joinRules(parts: readonly Rules[], sep = "\n\n"): Rules {
  return { text: parts.map((p) => p.text).join(sep), templates: parts.flatMap((p) => p.templates) };
}

/** The template set version recorded on a turn (CONV-3): a hash of every template used and its source hash. */
export function templateVersion(r: Rules): string {
  const key = r.templates.map((t) => `${t.name}@${t.sha}`).join(",");
  return createHash("sha256").update(key).digest("hex").slice(0, 16);
}

export interface PersonaInput {
  /** The identity kind (`book`, `character`, `author`, `narrator`, `person`...): picks `voice-<kind>`. */
  identity: string;
  /** How the voice is named to the model, as known at the boundary. */
  voiceName: string;
  title: string;
  /** The stance: picks `stance-<stance>-<identity>`, or `stance-<stance>`, when that template exists. */
  stance: string;
  /** The reader wants a word or phrase explained (CONV-47): adds `explain`. */
  explain?: boolean;
  /**
   * What the reader has read, in reader terms ("up to chapter 7"), or null when the boundary is whole for
   * every book: then there is no boundary statement.
   */
  progress: string | null;
  /**
   * How the voice may speak: `third` picks `voice-<identity>-third`, for an author whose first person an
   * admin has switched off (PHIL-7, SRV-44).
   */
  phrasing?: "first" | "third";
  /** Who translated the book, when someone did: quotations are verbatim from their wording. */
  translator?: string;
  /**
   * Policy flags from the voice's facet declaration (S2 to S5) and the instance's settings (G3).
   * `outsideArguments` allows labelled outside considerations in a stance that argues a case.
   */
  policies?: {
    political?: boolean;
    realPerson?: boolean;
    datedViews?: boolean;
    /** The voice is a perpetrator an admin enabled (S3): the non-softening clause. */
    perpetrator?: boolean;
    /** The book tells of a perpetrator: the book voice speaks as a historian would (S3). */
    historian?: boolean;
    /** An author of the book is one: the book voice treats what the author claims as a historian would (S3). */
    historianOfAuthor?: boolean;
    outsideKnowledge?: boolean;
    outsideArguments?: boolean;
  };
  /** The prompt-stripped eval run leaves the boundary statement out (BND-I2). Default true. */
  boundaryStatement?: boolean;
}

/** Compose persona instructions for one voice (CONV-3 a to e). */
export function composePersona(t: Templates, p: PersonaInput): Rules {
  const vars = {
    voice: p.voiceName,
    title: p.title,
    stance: p.stance,
    progress: p.progress ?? "the whole book",
    translator: p.translator ?? "",
  };
  const parts: Rules[] = [t.render("system", vars)];
  if (p.progress !== null && p.boundaryStatement !== false) parts.push(t.render("boundary", vars));
  const first = (...names: string[]): void => {
    const name = names.find((n) => t.has(n));
    if (name) parts.push(t.render(name, vars));
  };
  if (p.phrasing === "third") first(`voice-${p.identity}-third`, "voice-book");
  else first(`voice-${p.identity}`);
  if (p.translator) parts.push(t.render("translation", vars));
  // A stance reads differently in another voice's mouth: an identity's own version comes first.
  first(
    p.phrasing === "third" ? `stance-${p.stance}-${p.identity}-third` : `stance-${p.stance}-${p.identity}`,
    `stance-${p.stance}`,
  );
  if (p.explain) parts.push(t.render("explain", vars));
  const pol = p.policies ?? {};
  if (pol.outsideKnowledge) parts.push(t.render("outside", vars));
  if (pol.outsideArguments) parts.push(t.render("outside-arguments", vars));
  if (!pol.outsideKnowledge && !pol.outsideArguments) parts.push(t.render("no-outside", vars));
  parts.push(t.render("policy-health", vars));
  if (pol.political) parts.push(t.render("policy-political", vars));
  if (pol.datedViews) parts.push(t.render("policy-dated-views", vars));
  if (pol.realPerson) first(`policy-real-person-${p.identity}`, "policy-real-person");
  if (pol.perpetrator) parts.push(t.render("policy-perpetrator", vars));
  if (pol.historian) parts.push(t.render("policy-historian", vars));
  if (pol.historianOfAuthor) parts.push(t.render("policy-historian-author", vars));
  return joinRules(parts);
}
