// SPDX-License-Identifier: AGPL-3.0-only
// Reader preferences on the web (WEB-20, WEB-21, ENG-27). The host resolves them and hands the engine the
// result. They sync through the protocol as the reader's `preferences` document (M08); the web app keeps
// no user data in durable browser storage (WEB-3, WEB-I4).
import { DEFAULT_PREFERENCES, type ResolvedPreferences } from "@lore/engine";
import { type Body, type Envelope, rebase } from "@lore/api";
import { SyncClient } from "../sync/client.svelte.ts";
import type { Policy } from "./host.ts";

/** Preferences the host keeps for itself; the engine never sees them. */
export interface HostPreferences {
  /** "Hide chapter titles I have not reached" (WEB-21); null follows the book's policy. */
  hideUnreachedTitles: boolean | null;
  /** Read-aloud (AUD-43): speed as a multiple of the voice's own, the chosen voice, follow-text and highlight. */
  readAloudRate: number;
  /** A voice's `voiceURI`; null takes the browser's default voice for the book's language. */
  readAloudVoice: string | null;
  readAloudFollow: boolean;
  /** The reader's cap on read-along (AUD-32). */
  readAloudHighlight: "word+sentence" | "sentence" | "off";
  /** Offer "Mark as read up to here?" after reading ahead of the frontier (SYNC-24); "Don't ask again" clears it. */
  offerMarkRead: boolean;
  /** Offer "Where was I?" after this many days away from a book (WEB-58); 0 never offers it. */
  recapAfterDays: number;
}

export interface ReaderPreferences extends ResolvedPreferences, HostPreferences {}

export const DEFAULT_HOST_PREFERENCES: HostPreferences = {
  hideUnreachedTitles: null,
  readAloudRate: 1,
  readAloudVoice: null,
  readAloudFollow: true,
  readAloudHighlight: "word+sentence",
  offerMarkRead: true,
  recapAfterDays: 3,
};

export const DEFAULT_READER_PREFERENCES: ReaderPreferences = { ...DEFAULT_PREFERENCES, ...DEFAULT_HOST_PREFERENCES };

/** The keys of a partial set the engine takes. */
export function engineKeys(p: Partial<ReaderPreferences>): Partial<ResolvedPreferences> {
  return Object.fromEntries(Object.entries(p).filter(([k]) => !(k in DEFAULT_HOST_PREFERENCES)));
}

/** On for progressive books, off for open ones, unless the reader chose (WEB-21). */
export function hidesUnreached(p: ReaderPreferences, policy: Policy): boolean {
  return p.hideUnreachedTitles ?? policy !== "open";
}

/** Engine preferences only (the engine refuses keys it does not know). */
export function enginePart(p: ReaderPreferences): ResolvedPreferences {
  return engineKeys(p) as ResolvedPreferences;
}

/** Presets (WEB-20): named starting points, each a partial preference set. */
export const PRESETS = {
  standard: {},
  comfortable: { fontSize: 5, lineSpacing: "relaxed", margins: "wide", maxLineLength: "narrow" },
  large: { fontSize: 8, lineSpacing: "relaxed", bolder: true, fontFamily: "atkinson", maxLineLength: "narrow" },
  dyslexia: {
    fontFamily: "opendyslexic",
    fontSize: 5,
    lineSpacing: "loose",
    letterSpacing: "wide",
    wordSpacing: "wide",
    paragraphSpacing: "large",
    indentStyle: "block",
    align: "start",
  },
  night: { theme: "black", warmth: "medium" },
} as const satisfies Record<string, Partial<ReaderPreferences>>;

export type PresetId = keyof typeof PRESETS;

/**
 * A preset applied from the defaults, so choosing one gives the same text whatever came before. How the
 * reader moves through the book (mode, spread, images, footnotes, animation, pace) is kept.
 */
export function presetPreferences(id: PresetId, from: ReaderPreferences): Partial<ReaderPreferences> {
  const { mode, spread, images, footnotes, pageTurnAnimation, readingPaceWpm } = from;
  return {
    ...DEFAULT_PREFERENCES,
    mode,
    spread,
    images,
    footnotes,
    pageTurnAnimation,
    readingPaceWpm,
    ...PRESETS[id],
  };
}

/** The stored form: only the keys that differ from the defaults (a reset clears the key, §7.2). */
export function storedForm(p: ReaderPreferences): Body {
  const out: Body = {};
  for (const [k, v] of Object.entries(p)) {
    const d = (DEFAULT_READER_PREFERENCES as unknown as Record<string, unknown>)[k];
    if (v !== null && v !== undefined && JSON.stringify(v) !== JSON.stringify(d)) out[k] = v as Body[string];
  }
  return out;
}

/** Preferences from a stored document; keys this version does not know are ignored. */
export function fromStored(body: Body | undefined): ReaderPreferences {
  const out: Record<string, unknown> = { ...DEFAULT_READER_PREFERENCES };
  for (const [k, v] of Object.entries(body ?? {})) if (k in DEFAULT_READER_PREFERENCES) out[k] = v;
  return out as unknown as ReaderPreferences;
}

/**
 * The reader's preferences document (scope `user`), synced through the protocol (WEB-3, §7.2: one
 * document per scope, per-key rebase). Saves are debounced; conflicts rebase on the server's copy.
 */
export class PreferenceSync {
  private readonly client: SyncClient;
  private doc: Envelope | null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private wanted: Body | null = null;
  private saving: Promise<void> | null = null;
  private readonly untrack: () => void;

  constructor(client: SyncClient, docs: Envelope[]) {
    this.client = client;
    this.doc = docs.find((d) => d.type === "preferences" && !d.deleted && d.body?.["scope"] === "user") ?? null;
    this.untrack = client.track(this);
  }

  /** A change not yet sent: waiting for the debounce, or kept after a failed save. */
  unsent(): boolean {
    return this.wanted !== null;
  }

  /** The reader closes: send what is waiting, with keepalive. */
  close(): void {
    this.untrack();
    void this.flush(true);
  }

  values(): ReaderPreferences {
    return fromStored(this.doc?.body);
  }

  /** Adopt a newer copy pulled from the server (another device), unless a save is waiting. */
  adopt(docs: Envelope[]): ReaderPreferences | null {
    const d = docs.find((x) => x.type === "preferences" && !x.deleted && x.body?.["scope"] === "user");
    // Never while this tab has a save waiting or in flight: its own write comes back through the feed too.
    if (!d || this.wanted || this.saving || (this.doc && d.revision <= this.doc.revision)) return null;
    const before = JSON.stringify(this.values());
    this.doc = d;
    return JSON.stringify(this.values()) === before ? null : this.values();
  }

  save(p: ReaderPreferences): void {
    this.wanted = { scope: "user", ...storedForm(p) };
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.flush(), 800);
  }

  async flush(keepalive = false): Promise<void> {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    await this.saving;
    const working = this.wanted;
    if (!working) return;
    this.wanted = null;
    const saving = this.write(working, keepalive).catch(() => {
      this.wanted ??= working;
    });
    this.saving = saving;
    await saving;
    if (this.saving === saving) this.saving = null;
  }

  private async write(working: Body, keepalive: boolean): Promise<void> {
    let base: Body = this.doc?.body ?? { scope: "user" };
    for (let attempt = 0; attempt < 3; attempt++) {
      const m = this.doc
        ? (() => {
            const patch = rebase({ base, working }, this.doc.body ?? {}, { scope: "rebase" });
            if (!Object.keys(patch.set).length && !patch.clear.length) return null;
            return {
              mutationId: SyncClient.id("m"),
              type: "preferences",
              id: this.doc.id,
              op: "update",
              baseRevision: this.doc.revision,
              ...patch,
            };
          })()
        : { mutationId: SyncClient.id("m"), type: "preferences", id: SyncClient.id("p"), op: "create", set: working };
      if (!m) return;
      const [r] = await this.client.push([m], { keepalive });
      if (!r) return;
      if (r.record) {
        if (r.status === "conflict") base = this.doc?.body ?? { scope: "user" };
        this.doc = r.record;
      }
      if (r.status !== "conflict") return;
    }
  }
}
