// SPDX-License-Identifier: AGPL-3.0-only
// Who a real person is for the voice rules (S2, S3, CONV-35), and how the answers about one person add up.

export const realPersonKinds = ["none", "historical", "living-public", "living-private"] as const;
export type RealPerson = (typeof realPersonKinds)[number];
export const policyRoles = ["victim", "accused", "convicted", "perpetrator"] as const;
export type PolicyRole = (typeof policyRoles)[number];

/** One answer about a person: who they are and their part in what happened. */
export interface PersonClass {
  realPerson: RealPerson;
  policyRole: PolicyRole | null;
}

export interface Classification extends PersonClass {
  /**
   * What else is recorded about the same person, when two records of them were joined. Each restricts on
   * its own ("living" and "did serious harm" are switched separately), so none replaces another; an
   * admin's next decision about the person clears them.
   */
  also?: PersonClass[];
}

/** Everything recorded about one person, the main answer first. */
export const partsOf = (c: Classification): PersonClass[] => [
  { realPerson: c.realPerson, policyRole: c.policyRole },
  ...(c.also ?? []),
];

/** A part in what happened belongs to a real person, never to someone invented. */
export const contradictory = (c: PersonClass): boolean => c.realPerson === "none" && c.policyRole !== null;

/** How much a classification holds a voice back: never voiced, then off by default, then the first person. */
function weight(c: PersonClass): number {
  if (c.policyRole === "victim" || c.realPerson === "living-private") return 10;
  const role = c.policyRole ? { perpetrator: 6, convicted: 5, accused: 4 }[c.policyRole] : 0;
  return role || { "living-public": 3, historical: 2, none: 1 }[c.realPerson];
}

/**
 * Several records of one person as one classification that keeps every restriction of each. The one that
 * holds a voice back most comes first; the rest follow only where they can restrict something themselves.
 */
export function combine(first: Classification, ...more: Classification[]): Classification {
  const all = [first, ...more].flatMap(partsOf).sort((a, b) => weight(b) - weight(a));
  const key = (c: PersonClass): string => `${c.realPerson}/${c.policyRole ?? ""}`;
  const [main, ...rest] = all.filter((c, i) => all.findIndex((x) => key(x) === key(c)) === i);
  const also = rest.filter((c) => c.policyRole !== null || c.realPerson.startsWith("living"));
  return { ...main!, ...(also.length ? { also } : {}) };
}

/** Whether a classification keeps a person's voice off by default, so that losing it would give one back. */
export const restricted = (c: Classification): boolean =>
  partsOf(c).some((x) => x.policyRole !== null || x.realPerson === "living-private");
