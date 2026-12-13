// SPDX-License-Identifier: AGPL-3.0-only
// Dependency licence gate (D05, SRV-81, QA-42).
//  - Every installed dependency of every workspace package must carry an allowed licence,
//    or be on the reviewed exception list. Data-only licences are allowed only for packages
//    listed as data-only. Exceptions marked dev-only fail if the package reaches production.
//  - Packages that bundle binaries or model weights are listed for manual review.
//  - MPL-licensed directories never depend on or import AGPL-licensed ones.
//  - Every workspace package declares the licence its directory has in LICENSING.md.
//  - Stale exception or review entries fail (QA-44).
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { type Finding, isMain, readJson, repoRoot, report } from "./lib.ts";

export interface LicencePolicy {
  allowed: string[];
  /** Licences allowed only for packages in dataOnlyPackages (for example CC-BY-4.0). */
  dataOnly: string[];
  dataOnlyPackages: string[];
  exceptions: { name: string; licence: string; devOnly: boolean; reason: string }[];
  manualReview: { name: string; reason: string; reviewed: string }[];
  /** Directory licence map: workspace directory -> SPDX id. */
  directories: Record<string, string>;
}

export interface InstalledPackage {
  name: string;
  version: string;
  licence: string;
}

type PnpmLicences = Record<string, { name: string; versions: string[]; license?: string }[]>;

export function flattenPnpm(json: PnpmLicences): InstalledPackage[] {
  const out: InstalledPackage[] = [];
  for (const [licence, pkgs] of Object.entries(json)) {
    for (const p of pkgs)
      for (const v of p.versions) out.push({ name: p.name, version: v, licence: p.license ?? licence });
  }
  return out;
}

/** Evaluate a (simple) SPDX expression: OR needs one allowed side, AND needs both. */
export function spdxAllowed(expr: string, ok: (id: string) => boolean): boolean {
  const e = expr
    .trim()
    .replace(/^\((.*)\)$/, "$1")
    .trim();
  const or = splitTop(e, " OR ");
  if (or.length > 1) return or.some((x) => spdxAllowed(x, ok));
  const and = splitTop(e, " AND ");
  if (and.length > 1) return and.every((x) => spdxAllowed(x, ok));
  return ok(e.replace(/\+$/, ""));
}

function splitTop(e: string, sep: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < e.length; i++) {
    if (e[i] === "(") depth++;
    else if (e[i] === ")") depth--;
    else if (depth === 0 && e.startsWith(sep, i)) {
      parts.push(e.slice(start, i));
      start = i + sep.length;
      i += sep.length - 1;
    }
  }
  parts.push(e.slice(start));
  return parts;
}

export function checkDependencyLicences(
  policy: LicencePolicy,
  all: InstalledPackage[],
  prodNames: Set<string>,
): Finding[] {
  const out: Finding[] = [];
  const allowed = new Set(policy.allowed);
  const dataOnly = new Set(policy.dataOnly);
  const dataPkgs = new Set(policy.dataOnlyPackages);
  const usedExceptions = new Set<string>();
  const installed = new Set(all.map((p) => p.name));
  for (const p of all) {
    const ok = spdxAllowed(p.licence, (id) => allowed.has(id) || (dataOnly.has(id) && dataPkgs.has(p.name)));
    if (ok) continue;
    const ex = policy.exceptions.find((x) => x.name === p.name && x.licence === p.licence);
    if (!ex) {
      out.push({
        check: "licence",
        where: `${p.name}@${p.version}`,
        message: `licence "${p.licence}" is not on the allow list (LICENSING.md); replace the package or add a reviewed exception`,
      });
      continue;
    }
    usedExceptions.add(ex.name);
    if (ex.devOnly && prodNames.has(p.name)) {
      out.push({
        check: "licence",
        where: `${p.name}@${p.version}`,
        message: `exception is dev-only but the package is a production dependency`,
      });
    }
  }
  for (const ex of policy.exceptions) {
    if (!usedExceptions.has(ex.name)) {
      out.push({
        check: "licence",
        where: "tools/checks/licence-policy.json",
        message: `stale exception for ${ex.name}; remove it`,
      });
    }
  }
  for (const r of policy.manualReview) {
    if (!installed.has(r.name)) {
      out.push({
        check: "licence",
        where: "tools/checks/licence-policy.json",
        message: `stale manual-review entry for ${r.name}; remove it`,
      });
    }
  }
  return out;
}

const AGPL_DIRS = ["server", "web", "evals"];

/** MPL-licensed code never depends on or imports AGPL-licensed code (review A8). */
export function checkMplBoundary(root: string, policy: LicencePolicy): Finding[] {
  const out: Finding[] = [];
  const agplNames = new Set<string>();
  for (const d of AGPL_DIRS) {
    try {
      agplNames.add(readJson<{ name: string }>(path.join(root, d, "package.json")).name);
    } catch {
      /* directory may not have a package yet */
    }
  }
  for (const [dir, licence] of Object.entries(policy.directories)) {
    if (licence !== "MPL-2.0") continue;
    const base = path.join(root, dir);
    let pkg: {
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
      peerDependencies?: Record<string, string>;
    } = {};
    try {
      pkg = readJson(path.join(base, "package.json"));
    } catch {
      /* apple/ has no package.json */
    }
    for (const dep of Object.keys({ ...pkg.dependencies, ...pkg.devDependencies, ...pkg.peerDependencies })) {
      if (agplNames.has(dep))
        out.push({
          check: "mpl-boundary",
          where: `${dir}/package.json`,
          message: `MPL package depends on AGPL package ${dep}`,
        });
    }
    for (const file of walk(base)) {
      if (!/\.(ts|tsx|js|mjs|cjs|svelte|swift)$/.test(file)) continue;
      const text = readFileSync(file, "utf8");
      for (const m of text.matchAll(/(?:from|import|require\()\s*["']([^"']+)["']/g)) {
        const spec = m[1]!;
        const rel = path.relative(root, path.resolve(path.dirname(file), spec)).split(path.sep)[0];
        const hitsName = [...agplNames].some((n) => spec === n || spec.startsWith(`${n}/`));
        const hitsPath = spec.startsWith(".") && rel !== undefined && AGPL_DIRS.includes(rel);
        if (hitsName || hitsPath) {
          out.push({
            check: "mpl-boundary",
            where: path.relative(root, file),
            message: `MPL code imports AGPL code (${spec})`,
          });
        }
      }
    }
  }
  return out;
}

/** Every workspace package's declared licence matches its directory's licence. */
export function checkDeclaredLicences(root: string, policy: LicencePolicy): Finding[] {
  const out: Finding[] = [];
  for (const [dir, licence] of Object.entries(policy.directories)) {
    try {
      const pkg = readJson<{ license?: string }>(path.join(root, dir, "package.json"));
      if (pkg.license !== licence) {
        out.push({
          check: "declared-licence",
          where: `${dir}/package.json`,
          message: `license is "${pkg.license}", expected "${licence}"`,
        });
      }
    } catch {
      /* no package.json (apple/) */
    }
  }
  return out;
}

function* walk(dir: string): Generator<string> {
  let entries: string[];
  try {
    entries = readdirSync(dir);
  } catch {
    return;
  }
  for (const e of entries) {
    if (e === "node_modules" || e.startsWith(".")) continue;
    const p = path.join(dir, e);
    if (statSync(p).isDirectory()) yield* walk(p);
    else yield p;
  }
}

function pnpmLicences(prod: boolean): InstalledPackage[] {
  const args = ["licenses", "list", "--json", "--recursive"];
  if (prod) args.push("--prod");
  const raw = execFileSync("pnpm", args, { cwd: repoRoot, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  return raw.trim() === "" ? [] : flattenPnpm(JSON.parse(raw) as PnpmLicences);
}

if (isMain(import.meta.url)) {
  const policy = readJson<LicencePolicy>(path.join(repoRoot, "tools/checks/licence-policy.json"));
  const all = pnpmLicences(false);
  const prod = new Set(pnpmLicences(true).map((p) => p.name));
  report("licences", [
    ...checkDependencyLicences(policy, all, prod),
    ...checkMplBoundary(repoRoot, policy),
    ...checkDeclaredLicences(repoRoot, policy),
  ]);
}
