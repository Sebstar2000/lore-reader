// SPDX-License-Identifier: AGPL-3.0-only
// Record-type registration (sync-and-offline §7.1, SYNC-1): a type joins the one sync engine by declaring
// its fields, their merge strategies, size limits and whether clients may create or change it. No type
// gets endpoints or code paths of its own.
import type { Json, MergeStrategy } from "@lore/api";

export type FieldKind = "string" | "number" | "integer" | "boolean" | "string[]" | "json";

export interface FieldSpec {
  kind: FieldKind;
  merge: MergeStrategy;
  /** Required on create. */
  required?: boolean;
  /** Set on create only; later changes are refused. */
  immutable?: boolean;
  /** Null is a meaningful value (otherwise null is invalid, SYNC-6). */
  nullable?: boolean;
  /** May be removed with `clear`. */
  clearable?: boolean;
  /** Strings: most UTF-16 code units; arrays: most items. */
  max?: number;
  /** Allowed string values. */
  oneOf?: readonly string[];
}

export interface RecordType {
  name: string;
  /** Clients may create records of this type. */
  clientCreate: boolean;
  /** Clients may update or delete records of this type. */
  clientWrite: boolean;
  fields: Record<string, FieldSpec>;
  /**
   * Fields not declared by name (preferences: one field per key). Keys must match the pattern; each value
   * is JSON of at most `maxBytes`.
   */
  open?: { pattern: RegExp; maxBytes: number; maxFields: number; merge: MergeStrategy };
  /** The body field naming the record's book: access is checked on create (P2), and pulls filter by it. */
  bookField?: string;
  /** One live record per owner and scope (for example preferences per user, or per book). */
  scope?: (body: Record<string, Json>) => string | undefined;
  /** A rule across fields, checked on create (fields are immutable where it matters); the reason, or undefined. */
  check?: (body: Record<string, Json>) => string | undefined;
  /**
   * Runs on every client create and update after field validation, inside the push transaction: checks rules
   * that need the server's data and fills server-only fields (annotations re-anchor here, NOTE-12). Returns
   * the body to store, or the reason the mutation is rejected.
   */
  prepare?: (w: PrepareInput) => { body: Record<string, Json> } | { reject: string };
  /** Largest JSON body in bytes (SYNC-12). */
  maxBodyBytes: number;
}

export interface PrepareInput {
  ownerId: string;
  op: "create" | "update";
  /** The body after the client's patch (server-only fields still hold their stored values). */
  body: Record<string, Json>;
  /** The stored body before an update. */
  previous?: Record<string, Json>;
  /** The fields the client set or cleared. */
  touched: ReadonlySet<string>;
  /** Whether the writer may open the record's book (always true on create, which checks it first). */
  canAccessBook: boolean;
}

export class Registry {
  private readonly types = new Map<string, RecordType>();

  register(t: RecordType): void {
    if (this.types.has(t.name)) throw new Error(`sync type ${t.name} is registered twice`);
    if (t.bookField && !t.fields[t.bookField]) throw new Error(`sync type ${t.name}: unknown book field`);
    // Field names come from clients: with no prototype, `constructor` and the like are unknown fields.
    this.types.set(t.name, { ...t, fields: Object.assign(Object.create(null) as object, t.fields) });
  }

  get(name: string): RecordType | undefined {
    return this.types.get(name);
  }

  names(): string[] {
    return [...this.types.keys()];
  }

  /** Each field's merge strategy, for clients and the shared merge functions. */
  strategies(t: RecordType): Record<string, MergeStrategy> {
    return Object.fromEntries(Object.entries(t.fields).map(([k, f]) => [k, f.merge]));
  }
}

/** Field rules for a value, or the reason it is invalid. */
export function checkValue(spec: FieldSpec, v: Json): string | undefined {
  if (v === null) return spec.nullable ? undefined : "null-not-allowed";
  switch (spec.kind) {
    case "string":
      if (typeof v !== "string") return "invalid";
      if (spec.max !== undefined && v.length > spec.max) return "too-long";
      if (spec.oneOf && !spec.oneOf.includes(v)) return "invalid";
      return undefined;
    case "number":
      return typeof v === "number" && Number.isFinite(v) ? undefined : "invalid";
    case "integer":
      return Number.isInteger(v) ? undefined : "invalid";
    case "boolean":
      return typeof v === "boolean" ? undefined : "invalid";
    case "string[]":
      if (!Array.isArray(v) || v.some((x) => typeof x !== "string")) return "invalid";
      if (spec.max !== undefined && v.length > spec.max) return "too-long";
      return undefined;
    case "json":
      return undefined;
  }
}

// ---- Types this milestone registers ----

/** Reading preferences (data model §6, §7.2): one document per scope; per-key `rebase`. */
export const preferencesType: RecordType = {
  name: "preferences",
  clientCreate: true,
  clientWrite: true,
  fields: {
    scope: { kind: "string", merge: "rebase", required: true, immutable: true, oneOf: ["user", "book"] },
    bookId: { kind: "string", merge: "rebase", immutable: true, nullable: true, max: 64 },
  },
  open: { pattern: /^[a-z][a-zA-Z0-9]{0,39}$/, maxBytes: 256, maxFields: 64, merge: "rebase" },
  bookField: "bookId",
  scope: (b) => (b["scope"] === "book" ? `book:${String(b["bookId"])}` : "user"),
  // A book document names its book; the user document names none.
  check: (b) => ((b["scope"] === "book") === (typeof b["bookId"] === "string") ? undefined : "invalid-scope"),
  maxBodyBytes: 16_384,
};

/** The reading state of one book (§4.3): written only by the server from reading reports (B1, SYNC-8). */
export const readingStateType: RecordType = {
  name: "readingState",
  clientCreate: false,
  clientWrite: false,
  fields: {
    bookId: { kind: "string", merge: "server-only" },
    passId: { kind: "string", merge: "server-only", nullable: true },
    generation: { kind: "integer", merge: "server-only" },
    contentVersion: { kind: "string", merge: "server-only", nullable: true },
    position: { kind: "json", merge: "server-only", nullable: true },
    visibleRange: { kind: "json", merge: "server-only", nullable: true },
    frontier: { kind: "json", merge: "server-only", nullable: true },
    reachedUnits: { kind: "string[]", merge: "server-only" },
    frontierPercent: { kind: "number", merge: "server-only" },
  },
  bookField: "bookId",
  maxBodyBytes: 65_536,
};

/** A reading pass (SYNC-25a): server-created by the first reading and by "Start again". */
export const readingPassType: RecordType = {
  name: "readingPass",
  clientCreate: false,
  clientWrite: false,
  fields: {
    bookId: { kind: "string", merge: "server-only" },
    startedAt: { kind: "string", merge: "server-only" },
    endedAt: { kind: "string", merge: "server-only", nullable: true },
    label: { kind: "string", merge: "server-only", nullable: true },
    /** The pass's last frontier and position, kept when it ends. */
    frontier: { kind: "json", merge: "server-only", nullable: true },
    position: { kind: "json", merge: "server-only", nullable: true },
    contentVersion: { kind: "string", merge: "server-only", nullable: true },
  },
  bookField: "bookId",
  maxBodyBytes: 16_384,
};

const isLocator = (v: Json | undefined): boolean =>
  typeof v === "object" &&
  v !== null &&
  !Array.isArray(v) &&
  typeof v["blockId"] === "string" &&
  v["blockId"].length <= 64 &&
  Number.isInteger(v["offset"]) &&
  (v["offset"] as number) >= 0 &&
  Object.keys(v).length === 2;

/**
 * Where the reader is listening in one book (audio AUD-29, data model §6): kept apart from the reading state
 * and written by the listening device, so the active device wins (§7.2). Device read-aloud has no audio time
 * (AUD-43): `narrationId` and `ms` stay null and the locator is the position. Generated narration (later)
 * fills both and derives the locator through the timing conversion (AUD-30).
 */
export const listeningStateType: RecordType = {
  name: "listeningState",
  clientCreate: true,
  clientWrite: true,
  fields: {
    bookId: { kind: "string", merge: "rebase", required: true, immutable: true, max: 64 },
    contentVersion: { kind: "string", merge: "rebase", required: true, max: 64 },
    narrationId: { kind: "string", merge: "rebase", nullable: true, max: 64 },
    sectionId: { kind: "string", merge: "rebase", required: true, max: 64 },
    ms: { kind: "integer", merge: "rebase", nullable: true },
    locator: { kind: "json", merge: "rebase", required: true },
  },
  bookField: "bookId",
  scope: (b) => `book:${String(b["bookId"])}`,
  prepare: (w) => {
    if (!isLocator(w.body["locator"])) return { reject: "invalid-locator" };
    const ms = w.body["ms"];
    if (typeof ms === "number" && ms < 0) return { reject: "invalid" };
    return { body: w.body };
  },
  maxBodyBytes: 2_048,
};

export function defaultRegistry(): Registry {
  const r = new Registry();
  r.register(preferencesType);
  r.register(readingStateType);
  r.register(readingPassType);
  r.register(listeningStateType);
  return r;
}
