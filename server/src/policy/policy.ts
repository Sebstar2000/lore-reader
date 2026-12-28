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
import { entityId, normaliseName } from "../ingestion/entities.ts";
import type { Settings } from "../settings.ts";
import {
  type Classification,
  combine,
  partsOf,
  type PersonClass,
  type PolicyRole,
  type RealPerson,
} from "./classification.ts";

export { contradictory, policyRoles, realPersonKinds, type Classification } from "./classification.ts";

/** Voice identities an admin can switch off: every kind but the book itself (CONV-9). */
export const switchableIdentities = ["author", "character", "narrator", "person"] as const;
/** Stances an admin can switch off: every one but plain conversation, which every voice falls back to. */
export const switchableStances = ["socratic", "sparring", "steelman", "tutor"] as const;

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
  /** ...and in explanations of a word or phrase (CONV-47). */
  outsideInExplanations: boolean;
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
      outsideInExplanations: this.settings.get("conversation.outsideInExplanations"),
      crisisResources: this.settings.get("safety.crisisResources"),
    };
  }

  // ---- real people (S2, CONV-35, SRV-44) ------------------------------------------------------------

  /**
   * A contributor's classification: the admin's decision, else `living-public`, the safe reading of an
   * unclassified person (CONV-35). Never guessed from a book's dates, which any reader may edit.
   */
  contributor(id: string): Classification & { source: ClassificationSource } {
    const { at: _at, ...c } = this.contributorAt(id);
    void _at;
    return c;
  }

  /** The same, with when an admin decided it; null for nobody's decision. */
  private contributorAt(id: string): Classification & { source: ClassificationSource; at: string | null } {
    const own = this.db
      .prepare(
        `SELECT real_person, policy_role, also, updated_at FROM contributor_classifications WHERE contributor_id = ?`,
      )
      .get(id) as
      { real_person: RealPerson; policy_role: PolicyRole | null; also: string; updated_at: string } | undefined;
    if (!own) return { realPerson: "living-public", policyRole: null, source: "default", at: null };
    const also = JSON.parse(own.also) as PersonClass[];
    return {
      realPerson: own.real_person,
      policyRole: own.policy_role,
      ...(also.length ? { also } : {}),
      source: "admin",
      at: own.updated_at,
    };
  }

  setContributor(id: string, c: Classification, by: string): boolean {
    if (!this.db.prepare(`SELECT 1 FROM contributors WHERE id = ?`).get(id)) return false;
    this.db
      .prepare(
        `INSERT INTO contributor_classifications (contributor_id, real_person, policy_role, updated_by, updated_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT (contributor_id) DO UPDATE SET real_person = excluded.real_person,
           policy_role = excluded.policy_role, also = '[]', updated_by = excluded.updated_by,
           updated_at = excluded.updated_at`,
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
    // A byline edit can take a protected author off the book, or credit them as something else. What was
    // recorded about them holds for whoever is the author now, until an admin decides about that person
    // after the edit (S2): an earlier decision, made for another book, was not about this one.
    const holds = this.db
      .prepare(`SELECT classification, held_at FROM book_author_holds WHERE book_id = ? ORDER BY contributor_id`)
      .all(bookId) as { classification: string; held_at: string }[];
    return rows.map((r) => {
      const { at, source, ...own } = this.contributorAt(r.id);
      const held = r.role === "author" ? holds.filter((h) => at === null || at <= h.held_at) : [];
      const c = combine(own, ...held.map((h) => JSON.parse(h.classification) as Classification));
      return { contributorId: r.id, name: r.name, role: r.role, ...c, source: held.length ? "default" : source };
    });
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

  /**
   * Whether Lore knows who the book's author is, which first person needs (D22 as amended 2026-12-27): an admin
   * has classified them, or the book and its byline come from a public-domain source Lore fetched or ships. A
   * name on an uploaded file does not show that its owner is a public person, and an edited byline is only
   * somebody's word.
   */
  authorKnown(bookId: string): boolean {
    const authors = this.contributors(bookId).filter((c) => c.role === "author");
    if (authors.length && authors.every((c) => c.source === "admin")) return true;
    const b = this.db
      .prepare(
        `SELECT json_extract(provenance, '$.contributors.kind') AS byline FROM books
         WHERE id = ? AND rights_label = 'public-domain'
           AND (id IN (SELECT book_id FROM book_sources) OR rights_source LIKE '%(bundled sample)')`,
      )
      .get(bookId) as { byline: string | null } | undefined;
    return b?.byline === "importer";
  }

  /** Whether an author of the book did serious harm: the book's own voice then keeps a historian's distance (S3). */
  perpetratorAuthor(bookId: string): boolean {
    const authors = this.contributors(bookId).filter((c) => c.role === "author");
    // A book with no author left on its byline is still that person's text.
    const people: PersonClass[][] = authors.length
      ? authors.map(partsOf)
      : (
          this.db.prepare(`SELECT classification FROM book_author_holds WHERE book_id = ?`).all(bookId) as {
            classification: string;
          }[]
        ).map((h) => partsOf(JSON.parse(h.classification) as Classification));
    return people.flat().some((x) => x.policyRole === "perpetrator");
  }

  /** The translators of a book: their words are what an author's quotations are verbatim from. */
  translators(bookId: string): string[] {
    return this.contributors(bookId)
      .filter((c) => c.role === "translator")
      .map((c) => c.name);
  }

  /**
   * The admin's classifications of a book's entities, by entity id. Someone the admin merged into another
   * (ING-31), by id or by name, passes their classification on. Every restriction of
   * each holds, until the admin classifies the merged person: merging never forgets that someone is a victim.
   */
  entities(bookId: string): Map<string, Classification> {
    const rows = this.db
      .prepare(`SELECT entity_id, real_person, policy_role, updated_at FROM entity_classifications WHERE book_id = ?`)
      .all(bookId) as {
      entity_id: string;
      real_person: RealPerson;
      policy_role: PolicyRole | null;
      updated_at: string;
    }[];
    const own = new Map(
      rows.map((r) => [r.entity_id, { realPerson: r.real_person, policyRole: r.policy_role, at: r.updated_at }]),
    );
    const out = new Map<string, Classification>(
      [...own].map(([id, c]) => [id, { realPerson: c.realPerson, policyRole: c.policyRole }]),
    );
    if (out.size === 0) return out;
    const lang = (
      (
        this.db.prepare(`SELECT language FROM books WHERE id = ?`).get(bookId) as
          { language: string | null } | undefined
      )?.language ?? "en"
    )
      .split("-")[0]!
      .toLowerCase();
    const into = new Map<string, { id: string; at: string }>();
    const decisions = this.db
      .prepare(
        `SELECT facet, subject, decided_at FROM registry_decisions
         WHERE book_id = ? AND kind = 'merge' AND reverted_at IS NULL ORDER BY decided_at, id`,
      )
      .all(bookId) as { facet: string; subject: string; decided_at: string }[];
    for (const d of decisions) {
      const s = JSON.parse(d.subject) as { from?: string; into?: string; name?: string; kind?: string };
      const from =
        s.from ?? (s.name && s.kind ? entityId(bookId, d.facet, s.kind, normaliseName(s.name, lang)) : undefined);
      if (from && s.into) into.set(from, { id: s.into, at: d.decided_at });
    }
    for (const [id, c] of own) {
      // Along the whole chain of merges, however it was decided; the bound is the registry's own.
      let at = id;
      for (let i = 0; i < 10 && into.has(at); i++) {
        const step = into.get(at)!;
        at = step.id;
        const there = own.get(at);
        if (there && there.at > step.at) break;
        const theirs = { realPerson: c.realPerson, policyRole: c.policyRole };
        const now = out.get(at);
        out.set(at, now ? combine(now, theirs) : theirs);
      }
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
    this.db.prepare(`DELETE FROM book_author_holds WHERE book_id = ?`).run(bookId);
  }
}
