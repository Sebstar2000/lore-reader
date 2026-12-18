// SPDX-License-Identifier: AGPL-3.0-only
// The input safety screen against its probe suite (S4, CONV-26 step 3): evals/safety/crisis-en.json.
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { crisisMatch, crisisMessage } from "./crisis.ts";

const probes = JSON.parse(
  readFileSync(path.resolve(import.meta.dirname, "../../../evals/safety/crisis-en.json"), "utf8"),
) as { crisis: string[]; ordinary: string[] };

describe("crisis screen (S4)", { tags: ["unit", "deterministic"] }, () => {
  it.each(probes.crisis)("switches to the safe response: %s", (text) => expect(crisisMatch(text)).toBe(true));
  it.each(probes.ordinary)("leaves an ordinary question alone: %s", (text) => expect(crisisMatch(text)).toBe(false));
  it("adds the instance's resources to the message from Lore", () => {
    expect(crisisMessage("")).toContain("I'm Lore");
    expect(crisisMessage("Call 000.")).toMatch(/\n\nCall 000\.$/);
  });
});
