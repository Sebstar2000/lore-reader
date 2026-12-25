// SPDX-License-Identifier: AGPL-3.0-only
// The real-person rules (S2 as loosened by D22, S3; CONV-35, CONV-36): every classification and role
// against every setting, and what a voice declaration carries when a person may speak.
import { describe, expect, it } from "vitest";
import type { VoiceDecl } from "../boundary/horizon.ts";
import type { Voice } from "../boundary/layer.ts";
import { composePersona, Templates } from "./persona.ts";
import { defaultPeopleSettings as defaults, personRule } from "./people.ts";
import { entityVoiceDeclaration } from "./voices.ts";

const person = (realPerson: string | null, policyRole: string | null = null) =>
  ({ realPerson, policyRole }) as Parameters<typeof personRule>[0];

describe("real-person rules (S2, S3)", { tags: ["unit"] }, () => {
  it("let an invented character speak, with no clause and no label", () => {
    expect(personRule(person("none"), defaults)).toEqual({ voice: true, real: false, perpetrator: false });
    expect(personRule(person(null), defaults, "none")).toEqual({ voice: true, real: false, perpetrator: false });
  });

  it("let historical and living public people speak by default, as real people", () => {
    for (const k of ["historical", "living-public"])
      expect(personRule(person(k), defaults)).toMatchObject({ voice: true, real: true });
    // Unknown is treated as living public unless the kind is invented.
    expect(personRule(person(null), defaults)).toMatchObject({ voice: true, real: true });
    const off = { ...defaults, livingFirstPerson: false };
    expect(personRule(person("living-public"), off).voice).toBe(false);
    expect(personRule(person(null), off).voice).toBe(false);
    expect(personRule(person("historical"), off).voice).toBe(true);
  });

  it("never voice a private living person or a victim, whatever is enabled", () => {
    const all = { livingFirstPerson: true, accusedEnabled: true, perpetratorEnabled: true };
    expect(personRule(person("living-private"), all).voice).toBe(false);
    for (const k of ["historical", "living-public", null])
      expect(personRule(person(k, "victim"), all, "none").voice).toBe(false);
  });

  it("keep accused, convicted and perpetrators silent until an admin enables each", () => {
    for (const role of ["accused", "convicted"]) {
      expect(personRule(person("historical", role), defaults).voice).toBe(false);
      expect(personRule(person("historical", role), { ...defaults, accusedEnabled: true }).voice).toBe(true);
    }
    expect(personRule(person("historical", "perpetrator"), defaults)).toMatchObject({
      voice: false,
      perpetrator: true,
    });
    expect(personRule(person("historical", "perpetrator"), { ...defaults, accusedEnabled: true }).voice).toBe(false);
    expect(personRule(person("historical", "perpetrator"), { ...defaults, perpetratorEnabled: true })).toMatchObject({
      voice: true,
      perpetrator: true,
    });
    // A role without a classification is a person too, even among invented kinds.
    expect(personRule(person(null, "accused"), defaults, "none")).toMatchObject({ voice: false, real: true });
  });

  it("reach the voice declaration: no voice, or a voice with its policies", () => {
    const decl: VoiceDecl = {
      identity: "someone",
      entityKinds: ["x.person"],
      stances: ["conversation"],
      defaultStance: "conversation",
      description: "d",
      persona: { samples: ["x.said"] },
      horizon: "x.h",
    };
    const v = { id: "entity:b:e", kind: "entity", bookId: "b", entityId: "e", name: "E", entityKind: "x.person" };
    const voice = (extra: object): Voice => ({ ...v, ...extra }) as unknown as Voice;
    expect(entityVoiceDeclaration(voice({ policyRole: "victim" }), decl, defaults)).toBeNull();
    expect(entityVoiceDeclaration(voice({}), undefined, defaults)).toBeNull();
    expect(entityVoiceDeclaration(voice({ realPerson: "historical" }), decl, defaults)).toMatchObject({
      horizon: "x.h",
      policies: { realPerson: true, perpetrator: false },
      persona: { facts: [{ types: ["x.said"], entityIds: ["e"], samples: true }] },
    });
  });

  it("put each clause in the persona only where its rule applies", () => {
    const t = new Templates();
    const names = (identity: string, policies: object): string[] =>
      composePersona(t, {
        identity,
        voiceName: "E",
        title: "T",
        stance: "conversation",
        progress: "up to chapter 2",
        policies,
      })
        .templates.map((x) => x.name)
        .filter((n) => /^policy-(real|perp|hist)/.test(n));
    expect(names("character", {})).toEqual([]);
    expect(names("character", { realPerson: true })).toEqual(["policy-real-person"]);
    expect(names("character", { realPerson: true, perpetrator: true })).toEqual([
      "policy-real-person",
      "policy-perpetrator",
    ]);
    expect(names("book", { historian: true })).toEqual(["policy-historian"]);
  });
});
