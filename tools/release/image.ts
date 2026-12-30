// SPDX-License-Identifier: AGPL-3.0-only
// Say whether a version's image name is free, or already stands for exactly these images, so the Release
// workflow never moves a name that is taken:
//   node tools/release/image.ts ghcr.io <repository> <version> <digest>...
// It prints `state=free` or `state=ours`. Anything else, a registry that does not answer clearly included, is
// an error: "could not tell" must never read as "nothing is there".
import { isMain } from "../checks/lib.ts";

const accept = [
  "application/vnd.oci.image.index.v1+json",
  "application/vnd.docker.distribution.manifest.list.v2+json",
  "application/vnd.oci.image.manifest.v1+json",
  "application/vnd.docker.distribution.manifest.v2+json",
].join(", ");

export type Get = (url: string, headers: Record<string, string>) => Promise<Response>;

/** The images a name or digest stands for: the entries of an index, or the one image itself. Null when absent. */
async function imagesOf(
  get: Get,
  base: string,
  ref: string,
  headers: Record<string, string>,
): Promise<Set<string> | null> {
  const r = await get(`${base}/manifests/${ref}`, { ...headers, accept });
  if (r.status === 404) return null;
  if (r.status !== 200) throw new Error(`the registry answered ${r.status} for ${ref}`);
  const body = (await r.json()) as { manifests?: { digest: string }[] };
  if (body.manifests) return new Set(body.manifests.map((m) => m.digest));
  const digest = r.headers.get("docker-content-digest");
  if (!digest) throw new Error(`the registry gave no digest for ${ref}`);
  return new Set([digest]);
}

export async function nameState(
  get: Get,
  base: string,
  version: string,
  digests: string[],
  headers: Record<string, string> = {},
): Promise<"free" | "ours"> {
  if (digests.length === 0 || !digests.every((d) => /^sha256:[0-9a-f]{64}$/.test(d)))
    throw new Error("give the digest of every tested image");
  const tested = new Set<string>();
  for (const d of digests) {
    const images = await imagesOf(get, base, d, headers);
    if (!images) throw new Error(`the tested image ${d} is not in the registry`);
    for (const i of images) tested.add(i);
  }
  const named = await imagesOf(get, base, version, headers);
  if (!named) return "free";
  if (named.size === tested.size && [...named].every((i) => tested.has(i))) return "ours";
  throw new Error(`the name ${version} already stands for another image. Raise the version.`);
}

if (isMain(import.meta.url)) {
  const [registry = "", repository = "", version = "", ...digests] = process.argv.slice(2);
  try {
    // A registry on this machine is for trying the workflow's steps: plain HTTP and no sign-in.
    const local = /^(localhost|127\.0\.0\.1):\d+$/.test(registry);
    const origin = `${local ? "http" : "https"}://${registry}`;
    const headers: Record<string, string> = {};
    if (!local) {
      const basic = Buffer.from(`x-access-token:${process.env["GH_TOKEN"] ?? ""}`).toString("base64");
      const r = await fetch(`${origin}/token?service=${registry}&scope=repository:${repository}:pull`, {
        headers: { authorization: `Basic ${basic}` },
      });
      if (r.status !== 200) throw new Error(`the registry refused the sign-in (${r.status})`);
      headers["authorization"] = `Bearer ${((await r.json()) as { token: string }).token}`;
    }
    const state = await nameState(
      (url, h) => fetch(url, { headers: h }),
      `${origin}/v2/${repository}`,
      version,
      digests,
      headers,
    );
    process.stdout.write(`state=${state}\n`);
  } catch (e) {
    console.error((e as Error).message);
    process.exitCode = 1;
  }
}
