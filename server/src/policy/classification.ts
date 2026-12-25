// SPDX-License-Identifier: AGPL-3.0-only
// Who a real person is for the voice rules (S2, S3, CONV-35), and which of two answers protects them more.

export const realPersonKinds = ["none", "historical", "living-public", "living-private"] as const;
export type RealPerson = (typeof realPersonKinds)[number];
export const policyRoles = ["victim", "accused", "convicted", "perpetrator"] as const;
export type PolicyRole = (typeof policyRoles)[number];

export interface Classification {
  realPerson: RealPerson;
  policyRole: PolicyRole | null;
}

/** How much a classification holds a voice back: never voiced, then off by default, then the first person. */
function weight(c: Classification): number {
  if (c.policyRole === "victim" || c.realPerson === "living-private") return 10;
  const role = c.policyRole ? { perpetrator: 6, convicted: 5, accused: 4 }[c.policyRole] : 0;
  return role || { "living-public": 3, historical: 2, none: 1 }[c.realPerson];
}

/** Of two classifications for one person, the one that protects them more; the first when they are equal. */
export const stricter = <T extends Classification>(a: T, b: T): T => (weight(b) > weight(a) ? b : a);

/** Whether a classification keeps a person's voice off by default, so that losing it would give one back. */
export const restricted = (c: Classification): boolean => c.policyRole !== null || c.realPerson === "living-private";
