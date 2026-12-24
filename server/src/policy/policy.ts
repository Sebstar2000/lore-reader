// SPDX-License-Identifier: AGPL-3.0-only
// Content and voice policy (server-and-admin §4.9, SRV-43 to SRV-46, S2, S6, D22): what an admin has
// switched off or on, library-wide and per book, and who is a real person. `effective(bookId)` resolves it
// in one read, and conversation asks for it on every listing and every turn, so a change holds from the
// next turn of every open conversation.
//
// A book's policy can only be stricter than the library's (SRV-43): both lists of what is off apply, and
// "living people in the first person" is on only when both allow it. The one exception is SRV-44's explicit
// enable of voices for accused or convicted people, and for perpetrators (S3), which exists per book only
// and is off by default. The book voice in plain conversation can never be switched off (CONV-9), and
// nothing here can enable a voice for a victim or a living private individual (S2).
import type { DatabaseSync } from "node:sqlite";
import type { Clock } from "../determinism.ts";
import type { Settings } from "../settings.ts";

export const realPersonKinds = ["none", "historical", "living-public", "living-private"] as const;
export type RealPerson = (typeof realPersonKinds)[number];
export const policyRoles = ["victim", "accused", "convicted", "perpetrator"] as const;
export type PolicyRole = (typeof policyRoles)[number];

/** Voice identities an admin can switch off: every kind but the book itself (CONV-9). */
export const switchableIdentities = ["author", "character", "narrator", "person"] as const;
/** Stances an admin can switch off: every one but plain conversation, which every voice falls back to. */
export const switchableStances = ["socratic", "sparring", "steelman", "tutor"] as const;

export interface Classification {
  realPerson: RealPerson;
  policyRole: PolicyRole | null;
}

/** Where a classification comes from: an admin's decision, or the safe default for someone unclassified. */
export type ClassificationSource = "admin" | "default";

export interface LibraryPolicy {
  disabledProfiles: string[];
  disabledIdentities: string[];
  disabledStances: string[];
  /** First-person voices for living authors and living public figures (D22: on). */
  livingFirstPerson: boolean;
}

export interface BookPolicy {
  /** The book is treated as if its profile's voices and stances were off. */
  profileDisabled: boolean;
  disabledIdentities: string[];
  disabledStances: string[];
  /** Off for this book even when the library allows it. */
  livingFirstPersonOff: boolean;
  /** Voices for accused or convicted people in this book (SRV-44; off). */
  accusedEnabled: boolean;
  /** Voices for perpetrators in this book (S3, CONV-36; off). */
  perpetratorEnabled: boolean;
}

export const libraryDefaults: LibraryPolicy = {
  disabledProfiles: [],
  disabledIdentities: [],
  disabledStances: [],
  livingFirstPerson: true,
};
export const bookDefaults: BookPolicy = {
  profileDisabled: false,
  disabledIdentities: [],
  disabledStances: [],
  livingFirstPersonOff: false,
  accusedEnabled: false,
  perpetratorEnabled: false,
};

/** The resolved settings for one book (SRV-46). */
export interface EffectivePolicy {
  bookId: string;
  /** The book's profile is off (library-wide or for this book): only the plain book voice remains. */
  profileDisabled: boolean;
  disabledIdentities: string[];
  disabledStances: string[];
  livingFirstPerson: boolean;
  accusedEnabled: boolean;
  perpetratorEnabled: boolean;
  /** Labelled outside knowledge may be offered (G3). */
  outsideKnowledge: boolean;
  /** ...and in the book voice's Steelman and Challenge answers (philosophy-and-essays, PD-4). */
  outsideInArguments: boolean;
  crisisResources: string;
}

/** The stances a book voice keeps when its book's profile is off (the plain ones, M14). */
const plainStances = new Set(["conversation", "tutor"]);

/** Whether an identity in a stance is allowed for a book (S6). The plain book voice always is (CONV-9). */
export function voiceAllowed(p: EffectivePolicy, identity: string, stance?: string): boolean {
  if (identity !== "book" && (p.profileDisabled || p.disabledIdentities.includes(identity))) return false;
  if (stance === undefined || stance === "conversation") return true;
  if (p.profileDisabled && !plainStances.has(stance)) return false;
  return !p.disabledStances.includes(stance);
}

/** The author a book's author voice speaks for, with the classification its first person depends on. */
export interface BookAuthor extends Classification {
  contributorId: string;
  name: string;
  source: ClassificationSource;
}

export interface ContributorView extends BookAuthor {
  role: string;
}

/** Bylines that name nobody: a book with one has no author to voice. */
const nobody = /^(?:anonymous|anon\.?|unknown(?: author)?|various(?: authors)?|n\/?a)$/iu;

export class ContentPolicy {
  private readonly db: DatabaseSync;
  private readonly clock: Clock;
  private readonly settings: Settings;

  constructor(d: { db: DatabaseSync; clock: Clock; settings: Settings }) {
    this.db = d.db;
    this.clock = d.clock;
    this.settings = d.settings;
  }

  private body(scope: string): Record<string, unknown> {
    const r = this.db.prepare(`SELECT body FROM content_policies WHERE scope = ?`).get(scope) as
      { body: string } | undefined;
    return r ? (JSON.parse(r.body) as Record<string, unknown>) : {};
  }

  private save(scope: string, bookId: string | null, body: unknown, by: string): void {
    this.db
      .prepare(
        `INSERT INTO content_policies (scope, book_id, body, updated_by, updated_at) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT (scope) DO UPDATE SET body = excluded.body, revision = revision + 1,
           updated_by = excluded.updated_by, updated_at = excluded.updated_at`,
      )
      .run(scope, bookId, JSON.stringify(body), by, this.clock.now().toISOString());
  }

  library(): LibraryPolicy {
    return { ...libraryDefaults, ...this.body("library") };
  }

  setLibrary(patch: Partial<LibraryPolicy>, by: string): LibraryPolicy {
    const next = { ...this.library(), ...patch };
    this.save("library", null, next, by);
    return next;
  }

  book(bookId: string): BookPolicy {
    return { ...bookDefaults, ...this.body(bookId) };
  }

  setBook(bookId: string, patch: Partial<BookPolicy>, by: string): BookPolicy {
    const next = { ...this.book(bookId), ...patch };
    this.save(bookId, bookId, next, by);
    return next;
  }

  /** The resolved policy for a book, in one read (SRV-46). */
  effective(bookId: string): EffectivePolicy {
    const lib = this.library();
    const own = this.book(bookId);
    const profile = (
      this.db.prepare(`SELECT profile_id FROM book_profiles WHERE book_id = ?`).get(bookId) as
        { profile_id: string | null } | undefined
    )?.profile_id;
    const union = (a: string[], b: string[]): string[] => [...new Set([...a, ...b])].sort();
    return {
      bookId,
      profileDisabled: own.profileDisabled || (!!profile && lib.disabledProfiles.includes(profile)),
      disabledIdentities: union(lib.disabledIdentities, own.disabledIdentities),
      disabledStances: union(lib.disabledStances, own.disabledStances),
      livingFirstPerson: lib.livingFirstPerson && !own.livingFirstPersonOff,
      accusedEnabled: own.accusedEnabled,
      perpetratorEnabled: own.perpetratorEnabled,
      outsideKnowledge: this.settings.get("conversation.outsideKnowledge"),
      outsideInArguments: this.settings.get("conversation.outsideInArguments"),
      crisisResources: this.settings.get("safety.crisisResources"),
    };
  }

  // ---- real people (S2, CONV-35, SRV-44) ------------------------------------------------------------

  /**
   * A contributor's classification: the admin's decision, else `living-public`, the safe reading of an
   * unclassified person (CONV-35). Never guessed from a book's dates, which any reader may edit.
   */
  contributor(id: string): Classification & { source: ClassificationSource } {
    const own = this.db
      .prepare(`SELECT real_person, policy_role FROM contributor_classifications WHERE contributor_id = ?`)
      .get(id) as { real_person: RealPerson; policy_role: PolicyRole | null } | undefined;
    return own
      ? { realPerson: own.real_person, policyRole: own.policy_role, source: "admin" }
      : { realPerson: "living-public", policyRole: null, source: "default" };
  }

  setContributor(id: string, c: Classification, by: string): boolean {
    if (!this.db.prepare(`SELECT 1 FROM contributors WHERE id = ?`).get(id)) return false;
    this.db
      .prepare(
        `INSERT INTO contributor_classifications (contributor_id, real_person, policy_role, updated_by, updated_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT (contributor_id) DO UPDATE SET real_person = excluded.real_person,
           policy_role = excluded.policy_role, updated_by = excluded.updated_by, updated_at = excluded.updated_at`,
      )
      .run(id, c.realPerson, c.policyRole, by, this.clock.now().toISOString());
    return true;
  }

  /** The people credited on a book, with their classification. */
  contributors(bookId: string): ContributorView[] {
    const rows = this.db
      .prepare(
        `SELECT c.id, c.name, bc.role FROM book_contributors bc JOIN contributors c ON c.id = bc.contributor_id
         WHERE bc.book_id = ? ORDER BY bc.ordinal, c.id`,
      )
      .all(bookId) as { id: string; name: string; role: string }[];
    return rows.map((r) => ({ contributorId: r.id, name: r.name, role: r.role, ...this.contributor(r.id) }));
  }

  /**
   * The one author a book's author voice can speak for, or null: a book by several authors, or by nobody
   * named, has no single "I" whose words these are.
   */
  author(bookId: string): BookAuthor | null {
    const authors = this.contributors(bookId).filter((c) => c.role === "author");
    const one = authors.length === 1 ? authors[0]! : null;
    if (!one || nobody.test(one.name.trim())) return null;
    const { role: _role, ...author } = one;
    void _role;
    return author;
  }

  /** The translators of a book: their words are what an author's quotations are verbatim from. */
  translators(bookId: string): string[] {
    return this.contributors(bookId)
      .filter((c) => c.role === "translator")
      .map((c) => c.name);
  }

  /**
   * The admin's classifications of a book's entities, by entity id. An entity the admin merged into another
   * (ING-31) passes its classification on, unless the other has its own: merging a duplicate never forgets
   * that someone is a victim.
   */
  entities(bookId: string): Map<string, Classification> {
    const rows = this.db
      .prepare(`SELECT entity_id, real_person, policy_role FROM entity_classifications WHERE book_id = ?`)
      .all(bookId) as { entity_id: string; real_person: RealPerson; policy_role: PolicyRole | null }[];
    const out = new Map<string, Classification>(
      rows.map((r) => [r.entity_id, { realPerson: r.real_person, policyRole: r.policy_role }]),
    );
    if (out.size === 0) return out;
    const merges = this.db
      .prepare(
        `SELECT subject FROM registry_decisions WHERE book_id = ? AND kind = 'merge' AND reverted_at IS NULL
         ORDER BY decided_at, id`,
      )
      .all(bookId) as { subject: string }[];
    for (const m of merges) {
      const s = JSON.parse(m.subject) as { from?: string; into?: string };
      const c = s.from ? out.get(s.from) : undefined;
      if (c && s.into && !out.has(s.into)) out.set(s.into, c);
    }
    return out;
  }

  setEntity(bookId: string, entityId: string, c: Classification, by: string): void {
    this.db
      .prepare(
        `INSERT INTO entity_classifications (book_id, entity_id, real_person, policy_role, updated_by, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT (book_id, entity_id) DO UPDATE SET real_person = excluded.real_person,
           policy_role = excluded.policy_role, updated_by = excluded.updated_by, updated_at = excluded.updated_at`,
      )
      .run(bookId, entityId, c.realPerson, c.policyRole, by, this.clock.now().toISOString());
  }

  /** A deleted book keeps its row (P3), so its policy and its people's classifications go here. */
  bookDeleted(bookId: string): void {
    this.db.prepare(`DELETE FROM content_policies WHERE book_id = ?`).run(bookId);
    this.db.prepare(`DELETE FROM entity_classifications WHERE book_id = ?`).run(bookId);
  }
}
