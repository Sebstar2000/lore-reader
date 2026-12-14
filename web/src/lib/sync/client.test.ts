// SPDX-License-Identifier: AGPL-3.0-only
// @vitest-environment jsdom
// Closing the page with unsent writes (SYNC-41): what is only waiting goes out with keepalive; held writes
// after a failure, or writes that would be cut off, warn.
import { afterEach, describe, expect, it, vi } from "vitest";
import { SyncClient } from "./client.svelte.ts";

const close = (): boolean => {
  const e = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(e);
  return e.defaultPrevented;
};

describe("closing with unsent writes", { tags: ["unit"] }, () => {
  afterEach(() => vi.unstubAllGlobals());

  it("sends what waits for its debounce, and warns only for held or exposed writes", async () => {
    const client = new SyncClient("u1");
    let waiting = true;
    const writer = { unsent: () => waiting, flush: vi.fn(() => (waiting = false)) };
    const untrack = client.track(writer);
    // Only a debounce: sent with keepalive, no warning.
    expect(close()).toBe(false);
    expect(writer.flush).toHaveBeenCalledWith(true);
    // Held after a failure: warned.
    waiting = true;
    client.failed = true;
    expect(close()).toBe(true);
    // A write in flight without keepalive would be cut off: warned.
    client.failed = false;
    waiting = false;
    let answer!: (r: Response) => void;
    vi.stubGlobal("fetch", () => new Promise<Response>((r) => (answer = r)));
    const sent = client.send("POST", "/x", {});
    expect(close()).toBe(true);
    answer(new Response("{}", { status: 200 }));
    await sent;
    expect(close()).toBe(false);
    untrack();
    client.close();
  });
});
