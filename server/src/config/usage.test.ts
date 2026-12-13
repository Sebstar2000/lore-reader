// SPDX-License-Identifier: AGPL-3.0-only
// SRV-12: code reads config only through the typed schema, and the reference is generated from it.
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { configReference } from "./reference.ts";
import { declaredEnvNames } from "./schema.ts";

const srcDir = path.resolve(import.meta.dirname, "..");

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) return e.name === "testing" ? [] : sourceFiles(p);
    return e.name.endsWith(".ts") && !e.name.endsWith(".test.ts") ? [p] : [];
  });
}

describe("config usage (SRV-12)", { tags: ["repo"] }, () => {
  it("reads process.env only in config/load.ts", () => {
    const offenders = sourceFiles(srcDir)
      .filter((f) => path.relative(srcDir, f) !== path.join("config", "load.ts"))
      .filter((f) => /process\.env\b/.test(readFileSync(f, "utf8")));
    expect(offenders.map((f) => path.relative(srcDir, f))).toEqual([]);
  });

  it("names no LORE_ variable the schema does not declare", () => {
    const declared = new Set(declaredEnvNames());
    const undeclared: string[] = [];
    for (const f of sourceFiles(srcDir)) {
      for (const m of readFileSync(f, "utf8").matchAll(/\bLORE_[A-Z0-9_]+\b/g)) {
        if (m[0] !== "LORE_" && !declared.has(m[0])) undeclared.push(`${path.relative(srcDir, f)}: ${m[0]}`);
      }
    }
    expect(undeclared).toEqual([]);
  });

  it("keeps server/docs/configuration.md in step with the schema", () => {
    const committed = readFileSync(path.resolve(srcDir, "../docs/configuration.md"), "utf8");
    const normalise = (s: string): string =>
      s
        .replace(/\s+/g, " ")
        .replace(/ ?\| ?/g, "|")
        .replace(/-{3,}/g, "---");
    expect(normalise(committed), "run: pnpm --filter @lore/server config:reference").toBe(normalise(configReference()));
  });
});
