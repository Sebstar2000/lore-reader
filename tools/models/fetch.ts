// SPDX-License-Identifier: AGPL-3.0-only
// Install the bundled embedding model (AI-10) into models/<name>/, checked against the revision and
// SHA-256 checksums pinned in server/src/ai/embed/model.json. The image build and CI run it; nothing
// downloads a model at runtime.
//
//   node tools/models/fetch.ts                 download from the pinned repository revision
//   node tools/models/fetch.ts --from <dir>    copy from a local copy of that revision (offline)
//   node tools/models/fetch.ts --dest <dir>    install somewhere other than models/
//
// A file whose checksum does not match is refused and nothing is left in place.
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";

/** The repository root. This script imports nothing else from the repository, so the image build can run it alone. */
const repoRoot = path.resolve(import.meta.dirname, "..", "..");

interface Manifest {
  name: string;
  repository: string;
  revision: string;
  files: { path: string; sha256: string }[];
}

const manifestFile = path.join(repoRoot, "server/src/ai/embed/model.json");

function sha256(file: string): string {
  return createHash("sha256").update(readFileSync(file)).digest("hex");
}

async function download(url: string, to: string): Promise<void> {
  const res = await fetch(url, { redirect: "follow", headers: { "user-agent": "Lore" } });
  if (!res.ok || !res.body) throw new Error(`GET ${url}: HTTP ${res.status}`);
  writeFileSync(to, Buffer.from(await res.arrayBuffer()));
}

export async function fetchModel(opts: { from?: string; dest?: string } = {}): Promise<string> {
  const m = JSON.parse(readFileSync(manifestFile, "utf8")) as Manifest;
  const dest = path.join(opts.dest ?? path.join(repoRoot, "models"), m.name);
  if (m.files.every((f) => existsSync(path.join(dest, f.path)) && sha256(path.join(dest, f.path)) === f.sha256)) {
    console.log(`${m.name} is already installed at ${dest}`);
    return dest;
  }
  const staging = `${dest}.partial`;
  rmSync(staging, { recursive: true, force: true });
  for (const f of m.files) {
    const to = path.join(staging, f.path);
    mkdirSync(path.dirname(to), { recursive: true });
    if (opts.from) copyFileSync(path.join(opts.from, f.path), to);
    else await download(`${m.repository}/resolve/${m.revision}/${f.path}`, to);
    const got = sha256(to);
    if (got !== f.sha256) {
      rmSync(staging, { recursive: true, force: true });
      throw new Error(`${f.path}: SHA-256 ${got} does not match the pinned ${f.sha256}`);
    }
    console.log(`${f.path}: verified`);
  }
  rmSync(dest, { recursive: true, force: true });
  mkdirSync(path.dirname(dest), { recursive: true });
  renameSync(staging, dest);
  console.log(`installed ${m.name}@${m.revision.slice(0, 12)} at ${dest}`);
  return dest;
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  const opt = (name: string): string | undefined => {
    const i = args.indexOf(name);
    return i >= 0 ? args[i + 1] : undefined;
  };
  const from = opt("--from");
  const dest = opt("--dest");
  await fetchModel({ ...(from ? { from } : {}), ...(dest ? { dest } : {}) });
}
