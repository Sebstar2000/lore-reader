// SPDX-License-Identifier: AGPL-3.0-only
// The real-person rules (S2 as loosened by D22, S3; CONV-35, CONV-36) as one pure function: whether a
// person may speak in the first person here, and with which clauses. It reads only the classification the
// bounded layer carries for a voice and the settings in force for the book. Storing classifications and
// the settings themselves belongs to the content policy (SRV-44); listing, creating a conversation and
// every turn ask this again, so a changed classification or setting takes effect at once.
import type { EntityItem } from "../boundary/knowledge.ts";
import type { PersonClass } from "../policy/classification.ts";

export interface PeopleSettings {
  /** Living authors and living public figures speak in the first person (S2; on by default). */
  livingFirstPerson: boolean;
  /** An admin has enabled accused or convicted people for this book (S2; off by default). */
  accusedEnabled: boolean;
  /** An admin has enabled a perpetrator's own voice for this book (S3; off by default). */
  perpetratorEnabled: boolean;
}

export const defaultPeopleSettings: PeopleSettings = {
  livingFirstPerson: true,
  accusedEnabled: false,
  perpetratorEnabled: false,
};

export interface PersonInput {
  realPerson: EntityItem["realPerson"] | null;
  policyRole: EntityItem["policyRole"] | null;
  /** What other records of the same person say: every one of them must allow the voice. */
  also?: readonly PersonClass[];
}

export interface PersonRule {
  /** Whether this person has a voice of their own here. */
  voice: boolean;
  /** A real person: the grounding clause and label apply. */
  real: boolean;
  /** A perpetrator (S3): the non-softening clause for their voice, the historian framing for the book's. */
  perpetrator: boolean;
}

/**
 * The rule for one person. `unclassified` is what the facet says its unclassified entities are: invented
 * (`none`) or people, who count as living public. Someone with a policy role is a person, whatever else is
 * said of them: "not a real person" never opens a protected voice.
 */
export function personRule(
  p: PersonInput,
  s: PeopleSettings,
  unclassified: "none" | "living-public" = "living-public",
): PersonRule {
  const all = [p, ...(p.also ?? [])].map((x) => ruleFor(x, s, unclassified));
  return {
    voice: all.every((r) => r.voice),
    real: all.some((r) => r.real),
    perpetrator: all.some((r) => r.perpetrator),
  };
}

function ruleFor(p: Omit<PersonInput, "also">, s: PeopleSettings, unclassified: "none" | "living-public"): PersonRule {
  const role = p.policyRole ?? null;
  const said = p.realPerson ?? (role ? "living-public" : unclassified);
  const kind = role && said === "none" ? "living-public" : said;
  if (kind === "none") return { voice: true, real: false, perpetrator: false };
  const perpetrator = role === "perpetrator";
  const voice =
    kind !== "living-private" &&
    role !== "victim" &&
    (s.accusedEnabled || (role !== "accused" && role !== "convicted")) &&
    (s.perpetratorEnabled || !perpetrator) &&
    (s.livingFirstPerson || kind !== "living-public");
  return { voice, real: true, perpetrator };
}
