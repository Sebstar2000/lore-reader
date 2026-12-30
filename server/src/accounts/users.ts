// SPDX-License-Identifier: AGPL-3.0-only
// Users (SRV-17, SRV-18, SRV-20, SRV-33). Accounts are created only by first-run setup or an invite.
// Ids are stable; username and email are case-insensitive attributes a user may change, never keys.
import type { DatabaseSync } from "node:sqlite";
import { activityNotice } from "../sync/notice.ts";
import { uuid7, type Clock, type Ids } from "../determinism.ts";
import { ProblemError, type FieldError } from "../http/problem.ts";

export type Role = "admin" | "member" | "supervised";
export type Status = "active" | "disabled";

export interface UserRow {
  id: string;
  username: string;
  display_name: string;
  email: string | null;
  role: Role;
  status: Status;
  created_at: string;
  last_seen_at: string | null;
}

/** What a user sees of themselves, and what admins see in the user list. */
export interface UserView {
  id: string;
  username: string;
  displayName: string;
  email: string | null;
  role: Role;
  status: Status;
  createdAt: string;
  lastSeenAt: string | null;
}

export function userView(u: UserRow): UserView {
  return {
    id: u.id,
    username: u.username,
    displayName: u.display_name,
    email: u.email,
    role: u.role,
    status: u.status,
    createdAt: u.created_at,
    lastSeenAt: u.last_seen_at,
  };
}

export const userErrors = {
  usernameTaken: () =>
    new ProblemError(409, "users.username-taken", "Username taken", "Another account uses this username.", [
      { path: "username", code: "taken" },
    ]),
  emailTaken: () =>
    new ProblemError(409, "users.email-taken", "Email taken", "Another account uses this email address.", [
      { path: "email", code: "taken" },
    ]),
  supervisedNotEnabled: () =>
    new ProblemError(
      422,
      "users.supervised-not-enabled",
      "Supervised accounts are not available yet",
      "Supervised accounts arrive in a later version.",
    ),
  lastAdmin: () =>
    new ProblemError(
      409,
      "users.last-admin",
      "The last admin must stay",
      "An instance always keeps at least one active admin.",
    ),
  disabled: () =>
    new ProblemError(
      409,
      "users.disabled",
      "This account is disabled",
      "Turn the account back on before making a reset link for it.",
    ),
  notFound: () => new ProblemError(404, "users.not-found", "User not found"),
};

/** Letters, digits, `.`, `-` and `_`, 2 to 40 characters (SRV-18). */
const usernamePattern = /^[\p{L}\p{N}._-]{2,40}$/u;

/** The case-folded form uniqueness and sign-in match on. */
export function usernameKey(username: string): string {
  return username.normalize("NFKC").toLowerCase();
}

export function emailKey(email: string): string {
  return email.trim().normalize("NFKC").toLowerCase();
}

export function usernameProblem(v: unknown): FieldError | undefined {
  if (typeof v !== "string" || v === "") return { path: "username", code: "required" };
  if (!usernamePattern.test(v.normalize("NFKC"))) return { path: "username", code: "invalid" };
  return undefined;
}

/** Email is optional: `null` or absent is fine. */
export function emailProblem(v: unknown): FieldError | undefined {
  if (v === undefined || v === null) return undefined;
  if (typeof v !== "string" || v.length > 254 || !/^[^\s@]+@[^\s@]+$/.test(v.trim())) {
    return { path: "email", code: "invalid" };
  }
  return undefined;
}

export function displayNameProblem(v: unknown, path = "displayName"): FieldError | undefined {
  if (v === undefined) return undefined;
  if (typeof v !== "string" || v.trim() === "" || [...v].length > 100) return { path, code: "invalid" };
  return undefined;
}

export interface NewUser {
  username: string;
  displayName?: string | undefined;
  email?: string | null | undefined;
  role: Role;
  /** An encoded password hash; the user's first sign-in method. */
  passwordHash: string;
  createdBy: string | null;
}

/**
 * Create a user with their password, personal shelf and shelf memberships. Call inside a transaction.
 * Admins and members are members of the library shelf (data model §3); a supervised user would see
 * only granted shelves, and creating one is refused until supervised accounts are built (SRV-33).
 */
export function insertUser(db: DatabaseSync, det: { clock: Clock; ids: Ids }, u: NewUser): string {
  if (u.role === "supervised") throw userErrors.supervisedNotEnabled();
  const now = det.clock.now();
  const at = now.toISOString();
  const id = uuid7(det.ids, now);
  const username = u.username.normalize("NFKC");
  if (db.prepare(`SELECT 1 FROM users WHERE username_key = ?`).get(usernameKey(username))) {
    throw userErrors.usernameTaken();
  }
  const email = u.email ? u.email.trim() : null;
  if (email && db.prepare(`SELECT 1 FROM users WHERE email_key = ?`).get(emailKey(email))) {
    throw userErrors.emailTaken();
  }
  db.prepare(
    `INSERT INTO users (id, username, username_key, display_name, email, email_key, role, status, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, 'active', ?)`,
  ).run(
    id,
    username,
    usernameKey(username),
    u.displayName?.trim() || username,
    email,
    email ? emailKey(email) : null,
    u.role,
    at,
  );
  db.prepare(
    `INSERT INTO credentials (id, user_id, kind, password_hash, created_at) VALUES (?, ?, 'password', ?, ?)`,
  ).run(uuid7(det.ids, now), id, u.passwordHash, at);
  const personal = uuid7(det.ids, now);
  db.prepare(
    `INSERT INTO shelves (id, kind, name, owner_user_id, created_by, created_at) VALUES (?, 'personal', 'My shelf', ?, ?, ?)`,
  ).run(personal, id, u.createdBy, at);
  const grant = db.prepare(
    `INSERT INTO shelf_memberships (shelf_id, user_id, granted_by, granted_at) VALUES (?, ?, ?, ?)`,
  );
  grant.run(personal, id, u.createdBy, at);
  // Admins and members see the library; a supervised user only the shelves granted to them (D20).
  if (u.role === "admin" || u.role === "member") grant.run(libraryShelfId(db), id, u.createdBy, at);
  // Every user is told at first sign-in that admins can see the activity log (SRV-39a).
  db.prepare(
    `INSERT INTO user_notices (id, user_id, kind, message, created_at) VALUES (?, ?, 'activity-log', ?, ?)`,
  ).run(uuid7(det.ids, now), id, activityNotice, at);
  return id;
}

export function libraryShelfId(db: DatabaseSync): string {
  return (db.prepare(`SELECT id FROM shelves WHERE kind = 'library'`).get() as { id: string }).id;
}

export function personalShelfId(db: DatabaseSync, userId: string): string {
  return (
    db.prepare(`SELECT id FROM shelves WHERE kind = 'personal' AND owner_user_id = ?`).get(userId) as { id: string }
  ).id;
}

export function getUser(db: DatabaseSync, id: string): UserRow | undefined {
  return db.prepare(`SELECT * FROM users WHERE id = ?`).get(id) as UserRow | undefined;
}

/** Find a user by username or email (SRV-20). Usernames cannot contain `@`, so the two never collide. */
export function findByIdentifier(db: DatabaseSync, identifier: string): UserRow | undefined {
  const trimmed = identifier.trim();
  return (
    trimmed.includes("@")
      ? db.prepare(`SELECT * FROM users WHERE email_key = ?`).get(emailKey(trimmed))
      : db.prepare(`SELECT * FROM users WHERE username_key = ?`).get(usernameKey(trimmed))
  ) as UserRow | undefined;
}

export function activeAdminCount(db: DatabaseSync): number {
  return (
    db.prepare(`SELECT COUNT(*) AS n FROM users WHERE role = 'admin' AND status = 'active'`).get() as { n: number }
  ).n;
}

export function passwordHashOf(db: DatabaseSync, userId: string): string | undefined {
  return (
    db.prepare(`SELECT password_hash FROM credentials WHERE user_id = ? AND kind = 'password'`).get(userId) as
      { password_hash: string } | undefined
  )?.password_hash;
}

/** Set or replace the user's password credential. */
export function setPasswordHash(db: DatabaseSync, det: { clock: Clock; ids: Ids }, userId: string, hash: string): void {
  const now = det.clock.now();
  const updated = db
    .prepare(`UPDATE credentials SET password_hash = ? WHERE user_id = ? AND kind = 'password'`)
    .run(hash, userId);
  if (updated.changes === 0) {
    db.prepare(
      `INSERT INTO credentials (id, user_id, kind, password_hash, created_at) VALUES (?, ?, 'password', ?, ?)`,
    ).run(uuid7(det.ids, now), userId, hash, now.toISOString());
  }
}
