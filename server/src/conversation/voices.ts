// SPDX-License-Identifier: AGPL-3.0-only
// Voice declarations (CONV-1, CONV-2): what the engine reads about a voice, computed per request from the
// facets' declarations, the bounded voice and the real-person rules. Nothing here looks at a genre, a
// profile or a book (CONV-I6), and nothing is stored.
import type { VoiceDecl } from "../boundary/horizon.ts";
import type { Voice } from "../boundary/layer.ts";
import type { PersonaPlan } from "../context/assemble.ts";
import { personRule, type PeopleSettings } from "./people.ts";

/**
 * A facet's voice declaration (facet contract part 5, CONV-2): which identity kind a bounded voice is,
 * its stances, persona plan, horizon and policy flags. The engine reads only these; it never inspects genre.
 */
export interface VoiceDeclaration {
  identity: string;
  stances: string[];
  defaultStance: string;
  description: string;
  persona: PersonaPlan;
  /** The facet's horizon rule for this voice (BND-22). */
  horizon?: string;
  policies: {
    political?: boolean;
    datedViews?: boolean;
    realPerson?: boolean;
    perpetrator?: boolean;
    outsideKnowledge?: boolean;
  };
  /** Stances that may add labelled outside considerations (CONV-41, G3). */
  outsideStances?: string[];
  /** `third` for an author whose first person an admin has switched off (PHIL-7, SRV-44). */
  phrasing?: "third";
  /** The voice needs passages it can search by meaning; without them it is listed but cannot answer yet. */
  needsSearch?: boolean;
}

/**
 * The book voice for every readable book (CONV-9). It speaks from the latest in-bounds snapshots of the
 * facets' book-voice kinds (a recap, FIC-3): `book` kinds about the book, `named` kinds (a dossier) about
 * the entities a question names.
 */
export function bookVoiceDeclaration(
  v: Voice,
  snapshots: { book: string[]; named: string[] } = { book: [], named: [] },
  more: readonly VoiceDecl[] = [],
): VoiceDeclaration | null {
  if (v.kind !== "book") return null;
  const persona = bookVoicePersona(snapshots);
  const matching = [...new Set(more.flatMap((d) => d.persona.matching ?? []))];
  return {
    identity: "book",
    // What every book voice offers, then what the book's facets add (facet contract part 5).
    stances: [...new Set(["conversation", "tutor", ...more.flatMap((d) => d.stances)])],
    defaultStance: "conversation",
    description: more[0]?.description ?? "Ask the book about what you have read so far.",
    persona: {
      ...persona,
      facts: matching.length ? [{ types: matching, match: "question" }] : [],
      ...(more.some((d) => d.persona.absentWords) ? { absentWords: true } : {}),
    },
    policies: {
      outsideKnowledge: true,
      political: more.some((d) => d.policies?.political),
      datedViews: more.some((d) => d.policies?.datedViews),
    },
    outsideStances: [...new Set(more.flatMap((d) => d.outsideStances ?? []))],
  };
}

/**
 * The author's own voice (PHIL-7), where a facet of the book declares one and the real-person rules allow
 * it (CONV-35). Where nobody knows who the author is (`known`), or with the first person of living people
 * switched off, it stays, as the book's position in the third person; a victim or a living private person
 * has none.
 */
export function authorVoiceDeclaration(
  v: Voice,
  decl: VoiceDecl | undefined,
  settings: PeopleSettings,
  known: boolean,
): VoiceDeclaration | null {
  if (v.kind !== "author" || !decl) return null;
  const rule = personRule(v, { ...settings, livingFirstPerson: true });
  if (!rule.voice) return null;
  const first = known && personRule(v, settings).voice;
  return {
    identity: decl.identity,
    stances: [...decl.stances],
    defaultStance: decl.defaultStance,
    description: first ? decl.description : "Ask about the author's position, as this book puts it.",
    persona: {
      snapshots: (decl.persona.snapshots ?? []).map((kind) => ({ kind, subjectId: "book" })),
      facts: decl.persona.matching?.length ? [{ types: decl.persona.matching, match: "question" }] : [],
      ...(decl.persona.absentWords ? { absentWords: true } : {}),
    },
    policies: { ...decl.policies, realPerson: rule.real, perpetrator: rule.perpetrator },
    ...(first ? {} : { phrasing: "third" as const }),
    needsSearch: true,
  };
}

/** The book voice's persona plan from the facets' book-voice snapshot kinds. */
export function bookVoicePersona(snapshots: { book: string[]; named: string[] }): PersonaPlan {
  return {
    snapshots: snapshots.book.map((kind) => ({ kind, subjectId: "book" })),
    ...(snapshots.named.length ? { namedSnapshots: snapshots.named } : {}),
    facts: [],
  };
}

/** An entity's own voice, from its facet's declaration; null when it has none or the rules allow none (S2, S3). */
export function entityVoiceDeclaration(
  v: Voice,
  decl: VoiceDecl | undefined,
  settings: PeopleSettings,
): VoiceDeclaration | null {
  if (v.kind !== "entity" || !v.entityId || !decl) return null;
  const rule = personRule(v, settings, decl.unclassified);
  if (!rule.voice) return null;
  const id = v.entityId;
  return {
    identity: decl.identity,
    stances: [...decl.stances],
    defaultStance: decl.defaultStance,
    description: decl.description,
    persona: {
      snapshots: (decl.persona.snapshots ?? []).map((kind) => ({ kind, subjectId: id })),
      facts: [
        ...(decl.persona.samples?.length ? [{ types: decl.persona.samples, entityIds: [id], samples: true }] : []),
        ...(decl.persona.facts?.length ? [{ types: decl.persona.facts, entityIds: [id] }] : []),
      ],
    },
    ...(decl.horizon ? { horizon: decl.horizon } : {}),
    policies: { ...decl.policies, realPerson: rule.real, perpetrator: rule.perpetrator },
  };
}
