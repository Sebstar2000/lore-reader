// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from "vitest";
import { type Get, nameState } from "./image.ts";

const d = (c: string): string => `sha256:${c.repeat(64)}`;
/** A registry holding these refs: a status, or the digests an index lists (one image answers for itself). */
const registry =
  (refs: Record<string, number | string[]>): Get =>
  (url) => {
    const ref = url.split("/manifests/")[1]!;
    const held = refs[ref] ?? 404;
    if (typeof held === "number") return Promise.resolve(new Response("{}", { status: held }));
    const body = held.length === 1 && held[0] === ref ? {} : { manifests: held.map((digest) => ({ digest })) };
    return Promise.resolve(new Response(JSON.stringify(body), { headers: { "docker-content-digest": ref } }));
  };
const tested = { [d("a")]: [d("a")], [d("b")]: [d("b"), d("c")] };
const state = (named: Record<string, number | string[]>): Promise<string> =>
  nameState(registry({ ...tested, ...named }), "https://r/v2/x", "0.1.0", [d("a"), d("b")]);

describe("the release's image name", { tags: ["repo"] }, () => {
  it("is free only when the registry says so, and ours only for exactly the tested images", async () => {
    expect(await state({})).toBe("free");
    expect(await state({ "0.1.0": [d("c"), d("a"), d("b")] })).toBe("ours");
    await expect(state({ "0.1.0": [d("a"), d("b")] })).rejects.toThrow(/another image/);
    await expect(state({ "0.1.0": [d("a"), d("b"), d("e")] })).rejects.toThrow(/another image/);
  });

  it("never reads a refusal, an outage or a missing tested image as a free name", async () => {
    for (const status of [401, 403, 429, 500]) await expect(state({ "0.1.0": status })).rejects.toThrow(String(status));
    await expect(state({ [d("a")]: 404 })).rejects.toThrow(/not in the registry/);
    await expect(nameState(registry({}), "https://r/v2/x", "0.1.0", ["", d("a")])).rejects.toThrow(/digest/);
  });
});
