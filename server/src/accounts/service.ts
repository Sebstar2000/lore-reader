// SPDX-License-Identifier: AGPL-3.0-only
// Accounts: first-run setup, sign-in, invites, reset links, password changes, roles and status
// (SRV-15 to SRV-18, SRV-20, SRV-21, SRV-24, SRV-26, SRV-33). Routes in routes/accounts.ts call these.
import type { DatabaseSync } from "node:sqlite";
import { hashPassword, needsRehash, passwordProblem, verifyPassword, dummyHash } from "../auth/passwords.ts";
import type { Sessions } from "../auth/sessions.ts";
import {
  addressKey,
  identifierKey,
  maxFailuresPerAddress,
  maxFailuresPerIdentifier,
  maxFailuresPerIdentifierAnywhere,
  ownPasswordKey,
  pairKey,
  SignInThrottle,
} from "../auth/throttle.ts";
import { hashToken, newToken, sameSecret } from "../auth/tokens.ts";
import type { Config } from "../config/load.ts";
import { derive } from "../config/validate.ts";
import { transaction } from "../db/database.ts";
import { uuid7, type Clock, type Ids } from "../determinism.ts";
import { ProblemError, problems, type FieldError } from "../http/problem.ts";
import type { Logger } from "../log/logger.ts";
import {
  activeAdminCount,
  displayNameProblem,
  emailKey,
  emailProblem,
  findByIdentifier,
  getUser,
  insertUser,
  passwordHashOf,
  setPasswordHash,
  userErrors,
  usernameKey,
  usernameProblem,
  type Role,
  type Status,
  type UserRow,
} from "./users.ts";

const day = 24 * 3600 * 1000;
export const inviteDefaultDays = 7;
export const inviteMaxDays = 30;
export const resetLinkHours = 24;

export const accountErrors = {
  signInFailed: () =>
    new ProblemError(401, "auth.sign-in-failed", "Sign-in failed", "The username, email or password is not right."),
  setupDone: () => new ProblemError(409, "setup.complete", "Setup is already complete"),
  setupToken: () => new ProblemError(403, "setup.invalid-token", "The setup token is not right"),
  inviteInvalid: () =>
    new ProblemError(
      404,
      "invite.invalid",
      "Link not valid",
      "This invite or reset link does not exist, has expired, was revoked or was already used.",
    ),
  inviteNotFound: () => new ProblemError(404, "invite.not-found", "Invite not found"),
  wrongPassword: () =>
    new ProblemError(403, "auth.wrong-password", "Current password is not right", undefined, [
      { path: "currentPassword", code: "wrong" },
    ]),
};

export interface InviteView {
  id: string;
  kind: "invite" | "reset";
  role: Role | null;
  targetUserId: string | null;
  createdAt: string;
  expiresAt: string;
  status: "pending" | "used" | "revoked" | "expired";
}

interface InviteRow {
  id: string;
  kind: "invite" | "reset";
  role: Role | null;
  target_user_id: string | null;
  created_at: string;
  expires_at: string;
  used_at: string | null;
  revoked_at: string | null;
  created_by: string | null;
}

function fields(...list: (FieldError | undefined)[]): void {
  const found = list.filter((f): f is FieldError => f !== undefined);
  if (found.length > 0) throw problems.validation(found);
}

function passwordField(v: unknown, path: string): FieldError | undefined {
  const p = passwordProblem(v);
  return p ? { path, code: p } : undefined;
}

export interface NewAccountInput {
  username?: unknown;
  displayName?: unknown;
  email?: unknown;
  password?: unknown;
}

function validateNewAccount(b: NewAccountInput): {
  username: string;
  displayName?: string;
  email: string | null;
  password: string;
} {
  fields(
    usernameProblem(b.username),
    displayNameProblem(b.displayName),
    emailProblem(b.email),
    passwordField(b.password, "password"),
  );
  return {
    username: b.username as string,
    ...(typeof b.displayName === "string" ? { displayName: b.displayName } : {}),
    email: typeof b.email === "string" ? b.email : null,
    password: b.password as string,
  };
}

export class Accounts {
  readonly db: DatabaseSync;
  readonly sessions: Sessions;
  readonly throttle: SignInThrottle;
  private readonly det: { clock: Clock; ids: Ids };
  private readonly config: Config;
  private readonly log: Logger;
  private complete: boolean;

  constructor(opts: { db: DatabaseSync; sessions: Sessions; clock: Clock; ids: Ids; config: Config; log: Logger }) {
    this.db = opts.db;
    this.sessions = opts.sessions;
    this.det = { clock: opts.clock, ids: opts.ids };
    this.config = opts.config;
    this.log = opts.log;
    this.throttle = new SignInThrottle(opts.db, opts.clock);
    this.complete = this.readComplete();
  }

  private readComplete(): boolean {
    return (
      (this.db.prepare(`SELECT completed_at FROM setup_state`).get() as { completed_at: string | null })
        .completed_at !== null
    );
  }

  /** Setup cannot be undone while the server runs, so once complete the answer is cached. */
  setupComplete(): boolean {
    return (this.complete ||= this.readComplete());
  }

  /**
   * At boot, while no admin exists: store the hash of a fresh setup token (or of LORE_SETUP_TOKEN) and
   * print the setup URL with the token (SRV-15, SRV-D4). The token is shown only in this log line.
   */
  prepareSetup(): void {
    if (this.setupComplete()) return;
    const given = this.config.setupToken;
    const token = given ?? newToken(this.det.ids);
    this.db.prepare(`UPDATE setup_state SET token_hash = ?`).run(hashToken(token));
    const origin = derive(this.config).publicOrigin;
    if (given) {
      this.log.info(`first-run setup: open ${origin}/setup and enter the setup token you configured`, {
        code: "setup.pending",
      });
    } else {
      this.log.info(`first-run setup: open ${origin}/setup?token=${token}`, { code: "setup.pending" });
    }
  }

  /** First-run setup: create the first admin with a password (SRV-16). Possible once only. */
  async completeSetup(
    b: NewAccountInput & { setupToken?: unknown },
    address: string,
  ): Promise<{ user: UserRow; token: string }> {
    if (this.setupComplete()) throw accountErrors.setupDone();
    this.throttle.check([{ key: addressKey(address), max: maxFailuresPerAddress }]);
    const stored = (this.db.prepare(`SELECT token_hash FROM setup_state`).get() as { token_hash: string | null })
      .token_hash;
    if (typeof b.setupToken !== "string" || !stored || !sameSecret(hashToken(b.setupToken), stored)) {
      this.throttle.fail([addressKey(address)]);
      throw accountErrors.setupToken();
    }
    const input = validateNewAccount(b);
    const hash = await hashPassword(input.password);
    const userId = transaction(this.db, () => {
      if (this.readComplete() || activeAdminCount(this.db) > 0) throw accountErrors.setupDone();
      const id = insertUser(this.db, this.det, { ...input, role: "admin", passwordHash: hash, createdBy: null });
      this.db
        .prepare(`UPDATE setup_state SET completed_at = ?, token_hash = NULL`)
        .run(this.det.clock.now().toISOString());
      return id;
    });
    this.complete = true;
    this.log.info("first-run setup complete", { userId });
    return { user: getUser(this.db, userId)!, token: this.sessions.create(userId, "cookie").token };
  }

  /** Counts an attempt before checking it, so parallel guesses cannot outrun the limit. */
  private counted<T>(keys: string[], check: () => Promise<T>): Promise<T> {
    this.throttle.fail(keys);
    return this.unlessBusy(keys, check);
  }

  /** A server too busy to check a password has not learned it was wrong: the attempt is given back. */
  private async unlessBusy<T>(keys: string[], check: () => Promise<T>): Promise<T> {
    try {
      return await check();
    } catch (e) {
      if (e instanceof ProblemError && e.code === "server.busy") for (const k of keys) this.throttle.forgive(k);
      throw e;
    }
  }

  /**
   * Sign in by username or email plus password (SRV-20, SRV-21). The answer is the same whether or not the
   * account exists, and an unknown account costs the same hash as a known one.
   */
  async signIn(identifier: unknown, password: unknown, address: string): Promise<{ user: UserRow; token: string }> {
    if (typeof identifier !== "string" || identifier.trim() === "" || identifier.length > 300) {
      throw problems.validation([{ path: "identifier", code: "required" }]);
    }
    if (typeof password !== "string" || password === "" || password.length > 4096) {
      throw problems.validation([{ path: "password", code: "required" }]);
    }
    const idKey = identifierKey(identifier);
    const addrKey = addressKey(address);
    const pair = pairKey(identifier, address);
    this.throttle.check([
      { key: pair, max: maxFailuresPerIdentifier },
      { key: addrKey, max: maxFailuresPerAddress },
      { key: idKey, max: maxFailuresPerIdentifierAnywhere },
    ]);
    const user = findByIdentifier(this.db, identifier);
    const hash = user ? passwordHashOf(this.db, user.id) : undefined;
    const ok = await this.counted([pair, idKey, addrKey], async () =>
      verifyPassword(password, hash ?? (await dummyHash())),
    );
    if (!user || !hash || !ok || user.status !== "active") throw accountErrors.signInFailed();
    const rehashed = needsRehash(hash) ? await hashPassword(password) : undefined;
    // The hash took time: a reset, a password change or a disabled account in between wins.
    const token = transaction(this.db, () => {
      if (getUser(this.db, user.id)?.status !== "active" || passwordHashOf(this.db, user.id) !== hash) {
        throw accountErrors.signInFailed();
      }
      if (rehashed !== undefined) setPasswordHash(this.db, this.det, user.id, rehashed);
      this.db
        .prepare(`UPDATE credentials SET last_used_at = ? WHERE user_id = ? AND kind = 'password'`)
        .run(this.det.clock.now().toISOString(), user.id);
      return this.sessions.create(user.id, "cookie").token;
    });
    this.throttle.clear(pair);
    this.throttle.forgive(idKey);
    this.throttle.forgive(addrKey);
    return { user, token };
  }

  // Invites and reset links (SRV-18, SRV-26).

  private inviteView(r: InviteRow): InviteView {
    const now = this.det.clock.now().toISOString();
    return {
      id: r.id,
      kind: r.kind,
      role: r.role,
      targetUserId: r.target_user_id,
      createdAt: r.created_at,
      expiresAt: r.expires_at,
      status: r.used_at ? "used" : r.revoked_at ? "revoked" : r.expires_at <= now ? "expired" : "pending",
    };
  }

  createInvite(adminId: string | null, role: unknown, expiresInDays: unknown): { invite: InviteView; token: string } {
    if (role !== "admin" && role !== "member" && role !== "supervised") {
      throw problems.validation([{ path: "role", code: "invalid" }]);
    }
    if (role === "supervised") throw userErrors.supervisedNotEnabled();
    const days = expiresInDays ?? inviteDefaultDays;
    if (typeof days !== "number" || !Number.isInteger(days) || days < 1 || days > inviteMaxDays) {
      throw problems.validation([{ path: "expiresInDays", code: "out-of-range" }]);
    }
    return this.issue("invite", adminId, { role, expiresMs: days * day });
  }

  issueResetLink(adminId: string | null, userId: string): { invite: InviteView; token: string } {
    return transaction(this.db, () => {
      const user = getUser(this.db, userId);
      if (!user) throw userErrors.notFound();
      // A link made now would start working if the account were turned back on (SRV-26).
      if (user.status === "disabled") throw userErrors.disabled();
      // One live reset link per user: a new one revokes the old.
      this.db
        .prepare(
          `UPDATE invites SET revoked_at = ? WHERE kind = 'reset' AND target_user_id = ? AND used_at IS NULL AND revoked_at IS NULL`,
        )
        .run(this.det.clock.now().toISOString(), userId);
      return this.issue("reset", adminId, { targetUserId: userId, expiresMs: resetLinkHours * 3600 * 1000 });
    });
  }

  private issue(
    kind: "invite" | "reset",
    adminId: string | null,
    o: { role?: Role; targetUserId?: string; expiresMs: number },
  ): { invite: InviteView; token: string } {
    const now = this.det.clock.now();
    const id = uuid7(this.det.ids, now);
    const token = newToken(this.det.ids);
    this.db
      .prepare(
        `INSERT INTO invites (id, kind, token_hash, role, target_user_id, created_by, created_at, expires_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        kind,
        hashToken(token),
        o.role ?? null,
        o.targetUserId ?? null,
        adminId,
        now.toISOString(),
        new Date(now.getTime() + o.expiresMs).toISOString(),
      );
    return { invite: this.getInvite(id)!, token };
  }

  getInvite(id: string): InviteView | undefined {
    const r = this.db.prepare(`SELECT * FROM invites WHERE id = ?`).get(id) as InviteRow | undefined;
    return r ? this.inviteView(r) : undefined;
  }

  listInvites(): InviteView[] {
    return (this.db.prepare(`SELECT * FROM invites ORDER BY id DESC`).all() as unknown as InviteRow[]).map((r) =>
      this.inviteView(r),
    );
  }

  revokeInvite(id: string): InviteView {
    const changed = this.db
      .prepare(`UPDATE invites SET revoked_at = ? WHERE id = ? AND used_at IS NULL AND revoked_at IS NULL`)
      .run(this.det.clock.now().toISOString(), id).changes;
    const invite = this.getInvite(id);
    if (!invite) throw accountErrors.inviteNotFound();
    if (changed === 0 && invite.status !== "revoked") {
      throw new ProblemError(409, "invite.already-used", "This invite was already used");
    }
    return invite;
  }

  /**
   * What a link grants and whether it can still be used (WEB-11): role and expiry for an invite, and the
   * account's username for a reset link (its holder will set that account's password). Unknown tokens are
   * `invite.invalid`; used, revoked and expired links say which, so the page can explain.
   */
  inspectLink(
    token: unknown,
    kind: unknown,
  ): {
    kind: "invite" | "reset";
    status: InviteView["status"];
    role: Role | null;
    expiresAt: string;
    username: string | null;
  } {
    if (typeof token !== "string" || token === "") throw problems.validation([{ path: "token", code: "required" }]);
    if (kind !== "invite" && kind !== "reset") throw problems.validation([{ path: "kind", code: "invalid" }]);
    const row = this.db
      .prepare(`SELECT * FROM invites WHERE token_hash = ? AND kind = ?`)
      .get(hashToken(token), kind) as InviteRow | undefined;
    if (!row) throw accountErrors.inviteInvalid();
    const view = this.inviteView(row);
    const username =
      row.kind === "reset" && row.target_user_id ? (getUser(this.db, row.target_user_id)?.username ?? null) : null;
    return { kind: row.kind, status: view.status, role: row.role, expiresAt: row.expires_at, username };
  }

  /** The live link of `kind` with this token; throws when there is none. */
  private liveLink(kind: "invite" | "reset", token: unknown): InviteRow {
    if (typeof token !== "string" || token === "") throw problems.validation([{ path: "token", code: "required" }]);
    const row = this.db
      .prepare(
        `SELECT * FROM invites WHERE token_hash = ? AND kind = ? AND used_at IS NULL AND revoked_at IS NULL AND expires_at > ?`,
      )
      .get(hashToken(token), kind, this.det.clock.now().toISOString()) as InviteRow | undefined;
    if (!row) throw accountErrors.inviteInvalid();
    return row;
  }

  /**
   * Claim a live link of `kind` inside the caller's transaction; throws when there is none. Callers check
   * the link with `liveLink` before hashing a password, so a dead token costs no hash, and claim it here
   * again so two concurrent uses cannot both succeed.
   */
  private claim(kind: "invite" | "reset", token: unknown, usedBy: (row: InviteRow) => string): InviteRow {
    const now = this.det.clock.now().toISOString();
    const row = this.liveLink(kind, token);
    const user = usedBy(row);
    this.db.prepare(`UPDATE invites SET used_at = ?, used_by = ? WHERE id = ?`).run(now, user, row.id);
    return row;
  }

  /** Accept an invite: choose a username and a password, and be signed in (SRV-17, SRV-18). */
  async acceptInvite(b: NewAccountInput & { token?: unknown }): Promise<{ user: UserRow; token: string }> {
    const input = validateNewAccount(b);
    this.liveLink("invite", b.token);
    const hash = await hashPassword(input.password);
    const userId = transaction(this.db, () => {
      let created = "";
      this.claim("invite", b.token, (row) => {
        // Shelf grants record the admin who invited the user.
        created = insertUser(this.db, this.det, {
          ...input,
          role: row.role!,
          passwordHash: hash,
          createdBy: row.created_by,
        });
        return created;
      });
      return created;
    });
    return { user: getUser(this.db, userId)!, token: this.sessions.create(userId, "cookie").token };
  }

  /** Use a reset link: set a new password, end every other session, and be signed in (SRV-26). */
  async acceptReset(b: { token?: unknown; password?: unknown }): Promise<{ user: UserRow; token: string }> {
    fields(passwordField(b.password, "password"));
    this.liveLink("reset", b.token);
    const hash = await hashPassword(b.password as string);
    const userId = transaction(this.db, () => {
      const row = this.claim("reset", b.token, (r) => r.target_user_id!);
      if (getUser(this.db, row.target_user_id!)?.status !== "active") throw accountErrors.inviteInvalid();
      setPasswordHash(this.db, this.det, row.target_user_id!, hash);
      this.sessions.revokeAll(row.target_user_id!);
      return row.target_user_id!;
    });
    return { user: getUser(this.db, userId)!, token: this.sessions.create(userId, "cookie").token };
  }

  // The signed-in user's own account (SRV-20, SRV-24).

  updateMe(userId: string, b: { username?: unknown; displayName?: unknown; email?: unknown }): UserRow {
    fields(
      b.username === undefined ? undefined : usernameProblem(b.username),
      displayNameProblem(b.displayName),
      emailProblem(b.email),
    );
    transaction(this.db, () => {
      if (typeof b.username === "string") {
        const username = b.username.normalize("NFKC");
        const key = usernameKey(username);
        if (this.db.prepare(`SELECT 1 FROM users WHERE username_key = ? AND id <> ?`).get(key, userId)) {
          throw userErrors.usernameTaken();
        }
        this.db.prepare(`UPDATE users SET username = ?, username_key = ? WHERE id = ?`).run(username, key, userId);
      }
      if (typeof b.displayName === "string") {
        this.db.prepare(`UPDATE users SET display_name = ? WHERE id = ?`).run(b.displayName.trim(), userId);
      }
      if (b.email === null) {
        this.db.prepare(`UPDATE users SET email = NULL, email_key = NULL WHERE id = ?`).run(userId);
      } else if (typeof b.email === "string") {
        const email = b.email.trim();
        if (this.db.prepare(`SELECT 1 FROM users WHERE email_key = ? AND id <> ?`).get(emailKey(email), userId)) {
          throw userErrors.emailTaken();
        }
        this.db.prepare(`UPDATE users SET email = ?, email_key = ? WHERE id = ?`).run(email, emailKey(email), userId);
      }
    });
    return getUser(this.db, userId)!;
  }

  /** Void unused links: those that reset this user's password, and those this user made as an admin. */
  private revokeLinks(userId: string, which: "for" | "by"): void {
    const column = which === "for" ? "target_user_id" : "created_by";
    this.db
      .prepare(`UPDATE invites SET revoked_at = ? WHERE ${column} = ? AND used_at IS NULL AND revoked_at IS NULL`)
      .run(this.det.clock.now().toISOString(), userId);
  }

  /**
   * Change the password after checking the current one; optionally end every other session (SRV-24). The
   * browser's own session is replaced, so a copied cookie stops working too.
   */
  async changePassword(
    userId: string,
    sessionId: string | undefined,
    b: { currentPassword?: unknown; newPassword?: unknown; revokeOtherSessions?: unknown },
  ): Promise<{ revokedSessions: number; token?: string }> {
    fields(passwordField(b.newPassword, "newPassword"));
    if (b.revokeOtherSessions !== undefined && typeof b.revokeOtherSessions !== "boolean") {
      throw problems.validation([{ path: "revokeOtherSessions", code: "invalid" }]);
    }
    const guesses = ownPasswordKey(userId);
    this.throttle.check([{ key: guesses, max: maxFailuresPerIdentifier }]);
    const { currentPassword } = b;
    const current = passwordHashOf(this.db, userId);
    const right = await this.counted(
      [guesses],
      async () => typeof currentPassword === "string" && !!current && (await verifyPassword(currentPassword, current)),
    );
    if (!right) throw accountErrors.wrongPassword();
    const hash = await this.unlessBusy([guesses], () => hashPassword(b.newPassword as string));
    return transaction(this.db, () => {
      // The hashes took time: a reset or a sign-out everywhere in between wins.
      if (passwordHashOf(this.db, userId) !== current || (sessionId && !this.sessions.isLive(sessionId))) {
        throw accountErrors.wrongPassword();
      }
      this.throttle.clear(guesses);
      setPasswordHash(this.db, this.det, userId, hash);
      this.revokeLinks(userId, "for");
      // Other sessions end unless the user chooses to keep them (SRV-24 offers it; ending is the safe default).
      const revokedSessions = b.revokeOtherSessions !== false ? this.sessions.revokeAll(userId, sessionId) : 0;
      if (sessionId === undefined || this.sessions.kindOf(sessionId) !== "cookie") return { revokedSessions };
      this.sessions.revoke(userId, sessionId);
      return { revokedSessions, token: this.sessions.create(userId, "cookie").token };
    });
  }

  // Admin: roles and status (SRV-24, SRV-33). Every change applies on the user's next request.

  setRole(userId: string, role: unknown): { before: Role; after: UserRow } {
    if (role !== "admin" && role !== "member" && role !== "supervised") {
      throw problems.validation([{ path: "role", code: "invalid" }]);
    }
    if (role === "supervised") throw userErrors.supervisedNotEnabled();
    return transaction(this.db, () => {
      const u = getUser(this.db, userId);
      if (!u) throw userErrors.notFound();
      if (u.role === "admin" && role !== "admin" && u.status === "active" && activeAdminCount(this.db) <= 1) {
        throw userErrors.lastAdmin();
      }
      this.db.prepare(`UPDATE users SET role = ? WHERE id = ?`).run(role, userId);
      // Links made as an admin would be a way back in.
      if (role !== "admin") this.revokeLinks(userId, "by");
      return { before: u.role, after: getUser(this.db, userId)! };
    });
  }

  setStatus(userId: string, status: unknown): { before: Status; after: UserRow } {
    if (status !== "active" && status !== "disabled") throw problems.validation([{ path: "status", code: "invalid" }]);
    return transaction(this.db, () => {
      const u = getUser(this.db, userId);
      if (!u) throw userErrors.notFound();
      if (u.role === "admin" && u.status === "active" && status === "disabled" && activeAdminCount(this.db) <= 1) {
        throw userErrors.lastAdmin();
      }
      this.db.prepare(`UPDATE users SET status = ? WHERE id = ?`).run(status, userId);
      // Disabling ends every session, so re-enabling never revives one taken before (SRV-24).
      if (status === "disabled") {
        this.sessions.revokeAll(userId);
        this.revokeLinks(userId, "by");
        this.revokeLinks(userId, "for");
      }
      return { before: u.status, after: getUser(this.db, userId)! };
    });
  }

  /** Record an admin action in the audit log (SRV-11): ids and settings only, never user content. */
  audit(adminId: string | null, action: string, targetIds: string[], before?: unknown, after?: unknown): void {
    this.db
      .prepare(
        `INSERT INTO audit_events (at, admin_user_id, action, target_ids, before, after) VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(
        this.det.clock.now().toISOString(),
        adminId,
        action,
        JSON.stringify(targetIds),
        before === undefined ? null : JSON.stringify(before),
        after === undefined ? null : JSON.stringify(after),
      );
  }
}
