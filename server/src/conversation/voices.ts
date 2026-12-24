// SPDX-License-Identifier: AGPL-3.0-only
// Voice declarations (CONV-1, CONV-2): what the engine reads about a voice, computed per request from the
// facets' declarations, the bounded voice and the real-person rules. Nothing here looks at a genre, a
// profile or a book (CONV-I6), and nothing is stored.
import type { Voice } from "../boundary/layer.ts";
import type { PersonaPlan } from "../context/assemble.ts";
import type { VoiceDecl } from "../ingestion/registry.ts";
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
  policies: { political?: boolean; realPerson?: boolean; perpetrator?: boolean; outsideKnowledge?: boolean };
}

/**
 * The book voice for every readable book (CONV-9). It speaks from the latest in-bounds snapshots of the
 * facets' book-voice kinds (a recap, FIC-3): `book` kinds about the book, `named` kinds (a dossier) about
 * the entities a question names.
 */
export function bookVoiceDeclaration(
  v: Voice,
  snapshots: { book: string[]; named: string[] } = { book: [], named: [] },
): VoiceDeclaration | null {
  if (v.kind !== "book") return null;
  return {
    identity: "book",
    stances: ["conversation", "tutor"],
    defaultStance: "conversation",
    description: "Ask the book about what you have read so far.",
    persona: bookVoicePersona(snapshots),
    policies: { outsideKnowledge: true },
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
