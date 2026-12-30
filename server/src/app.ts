// SPDX-License-Identifier: AGPL-3.0-only
// The server process: boot, serve, and shut down gracefully (SRV-1, SRV-5, SRV-14).
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import type { Config } from "./config/load.ts";
import { redactedSummary } from "./config/load.ts";
import { environmentWarnings } from "./config/validate.ts";
import { checkpoint } from "./db/database.ts";
import type { Migration } from "./db/migrations.ts";
import type { Clock, Ids } from "./determinism.ts";
import { HealthRegistry } from "./diagnostics/diagnostics.ts";
import { trustedProxyList } from "./http/client-ip.ts";
import { IdempotencyStore } from "./http/idempotency.ts";
import { RateLimiter } from "./http/rate-limit.ts";
import { type Principal, type RouteDef, Router } from "./http/router.ts";
import { createHttpServer } from "./http/server.ts";
import { type Instance, openInstance } from "./instance.ts";
import type { Logger, ProblemSink } from "./log/logger.ts";
import { Accounts } from "./accounts/service.ts";
import { getUser } from "./accounts/users.ts";
import { canAccess } from "./access/books.ts";
import { Sessions } from "./auth/sessions.ts";
import { derive } from "./config/validate.ts";
import { accountRoutes } from "./routes/accounts.ts";
import { bookRoutes } from "./routes/books.ts";
import { importRoutes } from "./routes/imports.ts";
import { importerRoutes } from "./routes/importers.ts";
import { gutenbergAdapter } from "./importers/gutenberg.ts";
import { fetchTransport, type Transport } from "./importers/http.ts";
import { ImporterService } from "./importers/service.ts";
import { ImportService, LibraryEvents } from "./library/imports.ts";
import { collectBookFiles } from "./library/gc.ts";
import { LibraryService } from "./library/library.ts";
import { SampleBooks } from "./library/samples.ts";
import { CanonicalText } from "./library/text.ts";
import { comparePoints, type Locator, type Point, type TextRange } from "@lore/api";
import { devLoginConfigProblem, devRoutes } from "./routes/dev.ts";
import { systemRoutes } from "./routes/system.ts";
import { notebookRoutes } from "./routes/notebook.ts";
import { syncRoutes } from "./routes/sync.ts";
import { Annotations, annotationType, tagType, parseAnchor } from "./notebook/annotations.ts";
import { ActivityLog } from "./sync/activity.ts";
import { ReadingService } from "./sync/reading.ts";
import { defaultRegistry, type RecordType } from "./sync/registry.ts";
import { SyncService } from "./sync/service.ts";
import { serverVersion } from "./version.ts";
import { defaultWebBuild, loadWebApp } from "./web/mount.ts";
import { randomBytes } from "node:crypto";
import { aiRoutes } from "./routes/ai.ts";
import { createAi, type Ai, type AiOptions } from "./ai/service.ts";
import { defaultModelsDir } from "./ai/embed/bundled.ts";
import { queryVector, turnFields } from "./ai/types.ts";
import { PassageIndex } from "./search/indexer.ts";
import { type Boundary, BoundaryService, type PositionHint } from "./boundary/service.ts";
import { BoundedData } from "./boundary/layer.ts";
import { TermStore } from "./boundary/unbounded.ts";
import { IngestionService } from "./ingestion/service.ts";
import type { FacetModule } from "./ingestion/registry.ts";
import { boundaryRoutes } from "./routes/boundary.ts";
import { Assembler } from "./context/assemble.ts";
import { KindClassifier } from "./context/kinds.ts";
import { TraceStore } from "./context/traces.ts";
import { contextRoutes } from "./routes/context.ts";
import { ingestionRoutes } from "./routes/ingestion.ts";
import { ConversationEngine } from "./conversation/engine.ts";
import { authorVoiceDeclaration, bookVoiceDeclaration, entityVoiceDeclaration } from "./conversation/voices.ts";
import { Templates } from "./conversation/persona.ts";
import { ConversationStore } from "./conversation/store.ts";
import { remapConversations } from "./conversation/remap.ts";
import { ContentPolicy, voiceAllowed } from "./policy/policy.ts";
import { policyRoutes } from "./routes/policy.ts";
import { conversationRoutes } from "./routes/conversations.ts";
import { explorerRoutes } from "./routes/explorer.ts";
import type { ElementDeps } from "./explorer/elements.ts";
import { whoIs } from "./explorer/who.ts";
import { type OwnNote, recapOf } from "./recaps/recap.ts";
import { builtinFacets } from "./facets/index.ts";

export interface AppOptions {
  config: Config;
  clock: Clock;
  ids: Ids;
  log: Logger;
  attachSink?: (sink: ProblemSink) => void;
  migrations?: readonly Migration[];
  /** Extra routes (tests). */
  extraRoutes?: (deps: { instance: Instance }) => RouteDef[];
  /** Who is calling (tests only): replaces session authentication. */
  authenticate?: (req: import("node:http").IncomingMessage) => Principal | null | Promise<Principal | null>;
  /** Start the backup scheduler (default true). */
  scheduler?: boolean;
  /** Read /proc/self/mountinfo from here instead (tests). */
  mountinfo?: string;
  /** Overrides the configured conversion timeout (tests). */
  conversionTimeoutMs?: number;
  /** Overrides the free space read from the data disk (tests). */
  freeBytes?: () => Promise<number>;
  /** Runs after the instance opens and before the server listens (tests: seed users). */
  beforeServe?: (instance: Instance, accounts: Accounts) => void | Promise<void>;
  /** Extra synced record types (tests: types later milestones own). */
  syncTypes?: RecordType[];
  /** Replaces network access for public-domain importers (tests never reach a source). */
  importerTransport?: Transport;
  /** Replaces waiting between importer requests (tests). */
  importerSleep?: (ms: number) => Promise<void>;
  /** The built web app's directory (default `web/build`); null serves the API only. */
  webDir?: string | null;
  /** Provider layer options (tests: fake adapters, a cassette). A serving instance passes none. */
  ai?: AiOptions;
  /** Knowledge facet modules (the R1 modules register at their milestones; tests pass their own). */
  facets?: readonly FacetModule[];
}

export interface App {
  instance: Instance;
  server: Server;
  router: Router;
  health: HealthRegistry;
  accounts: Accounts;
  imports: ImportService;
  library: LibraryService;
  samples: SampleBooks;
  importers: ImporterService;
  text: CanonicalText;
  events: LibraryEvents;
  sync: SyncService;
  reading: ReadingService;
  activity: ActivityLog;
  annotations: Annotations;
  ai: Ai;
  passages: PassageIndex;
  /** The ingestion framework (M15): jobs, the runner, extraction and stored knowledge. */
  ingestion: IngestionService;
  /** The Boundary service (M12): the only way to get a Boundary. */
  boundary: BoundaryService;
  /** The bounded data layer (M12): the only reader-facing read path to book knowledge (B3). */
  bounded: BoundedData;
  /** Stored term indexes, exemptions and reveal pairs (unbounded; ingestion and admin only). */
  terms: TermStore;
  /** The one context assembly engine (M13). */
  engine: Assembler;
  /** Kept context traces (BND-44). */
  traces: TraceStore;
  /** Conversations and the turn pipeline (M14). */
  conversations: ConversationEngine;
  conversationStore: ConversationStore;
  /** The bound port (useful with port 0). */
  port(): number;
  /** Graceful shutdown (SRV-5). Resolves when done; never rejects. */
  stop(reason?: string): Promise<void>;
}

/** Shutdown hooks other areas register: release job leases and similar (SRV-5). */
export type ShutdownHook = () => Promise<void> | void;

export async function startApp(opts: AppOptions): Promise<App> {
  const { config, clock, ids, log } = opts;
  const startedAt = clock.now();
  const instance = await openInstance({
    config,
    clock,
    ids,
    log,
    ...(opts.migrations ? { migrations: opts.migrations } : {}),
    ...(opts.attachSink ? { attachSink: opts.attachSink } : {}),
  });

  const warnings = environmentWarnings(config, opts.mountinfo);
  for (const w of warnings) log.warn(w, { code: "boot.warning" });

  const health = new HealthRegistry();
  health.register("database", () => {
    const row = instance.db.prepare("PRAGMA quick_check").get() as { quick_check: string };
    return row.quick_check === "ok" ? { status: "ok" } : { status: "fail", detail: "quick_check failed" };
  });
  health.register("backups", () => {
    const f = instance.backups.status.lastFailure;
    const s = instance.backups.status.lastSuccess;
    if (f && (!s || f.at > s.at)) return { status: "fail", detail: `last backup failed at ${f.at}` };
    return { status: "ok" };
  });

  const sessions = new Sessions(instance.db, clock, ids, config);
  const accounts = new Accounts({ db: instance.db, sessions, clock, ids, config, log });
  await opts.beforeServe?.(instance, accounts);
  accounts.prepareSetup();
  if (config.dev.agentLogin) {
    const problem = devLoginConfigProblem(config);
    log.warn(`the dev-agent sign-in is enabled${problem ? `, but refuses every request: ${problem}` : ""}`, {
      code: "dev.login-enabled",
    });
  }

  const text = new CanonicalText(instance.db);
  const events = new LibraryEvents();
  const imports = new ImportService({
    db: instance.db,
    config,
    clock,
    ids,
    log,
    backups: instance.backups,
    text,
    events,
    settings: instance.settings,
    // Built further down; conversions start once everything is (resume below).
    layer: () => ai.layer,
    ...(opts.conversionTimeoutMs !== undefined ? { conversionTimeoutMs: opts.conversionTimeoutMs } : {}),
    ...(opts.freeBytes ? { freeBytes: opts.freeBytes } : {}),
  });
  const library = new LibraryService({
    db: instance.db,
    dataDir: config.paths.data,
    clock,
    ids,
    log,
    backups: instance.backups,
    settings: instance.settings,
    events,
    // The searchable tier (M10) is built further down; the library only asks once requests arrive.
    search: {
      capability: (bookId) => {
        const c = ingestion.capability(bookId);
        return {
          tier: c.tier,
          facets: {
            passages: c.passages.state,
            ...Object.fromEntries(Object.entries(c.facets).map(([f, x]) => [f, x.state])),
          },
        };
      },
      currentSpace: () => passages.currentSpace(),
    },
  });
  const samples = new SampleBooks(imports);
  const registry = defaultRegistry();
  registry.register(annotationType(text));
  registry.register(tagType);
  for (const t of opts.syncTypes ?? []) registry.register(t);
  const sync = new SyncService({
    db: instance.db,
    clock,
    registry,
    canAccess: (userId, bookId) => canAccess(instance.db, userId, bookId),
  });
  const reading = new ReadingService({
    db: instance.db,
    sync,
    text,
    clock,
    ids,
    log,
    settings: instance.settings,
    toleranceChars: config.sync.frontierToleranceChars,
  });
  const annotations = new Annotations({ db: instance.db, text, sync, log });
  // Re-anchor when a book gets a new content version (NOTE-8), and finish any run a restart cut short.
  events.on("book.contentVersionChanged", ({ bookId }) => {
    setImmediate(() => {
      try {
        annotations.reanchorBook(bookId);
      } catch (e) {
        log.error("re-anchoring failed", { bookId, error: (e as Error).message });
      }
    });
  });
  annotations.reanchorAll();
  const activity = new ActivityLog({
    db: instance.db,
    dataDir: config.paths.data,
    clock,
    settings: instance.settings,
    retentionDays: config.activity.retentionDays,
  });
  const importers = new ImporterService({
    db: instance.db,
    dataDir: config.paths.data,
    clock,
    ids,
    log,
    settings: instance.settings,
    imports,
    adapters: [
      gutenbergAdapter({
        catalogUrl: config.importers.gutenbergCatalogUrl,
        mirrorUrl: config.importers.gutenbergMirrorUrl,
        maxBookBytes: () => imports.uploadLimit(),
        archiveLimits: () => ({
          maxEntries: config.library.maxArchiveEntries,
          maxTotalBytes: config.library.maxUnpackedBytes,
          maxRatio: config.library.maxCompressionRatio,
        }),
      }),
    ],
    transport: opts.importerTransport ?? fetchTransport,
    ...(opts.importerSleep ? { sleep: opts.importerSleep } : {}),
  });
  await importers.loadCatalogs();
  importers.resume();

  // The provider layer (RL2) and the searchable tier (M10). Cassettes are for tests, evals and scripts
  // against disposable instances: a production instance serving users refuses them (AI-27).
  if (opts.ai?.cassette && config.production)
    throw new Error("cassette record and replay are refused on a production instance");
  const ai = createAi(
    {
      db: instance.db,
      clock,
      ids,
      log,
      secrets: instance.secrets,
      modelsDir: config.ai.modelsDir ?? defaultModelsDir,
      embedThreads: config.ai.embedThreads,
    },
    // The serving instance has no process cap; its jobs and turns carry their own (AI-20).
    { processCap: null, ...opts.ai },
  );
  // The ingestion framework (M15): every heavy background task is a job on one protocol, run by the
  // in-process runner (ING-1, ING-7). The term index (M12) and passages (M10) are job kinds on it.
  const terms = new TermStore({ db: instance.db, clock });
  // What an admin has switched off or on, and who is a real person (SRV-43 to SRV-46): knowledge carries the
  // classifications to the bounded layer, and conversation asks for the settings on every turn.
  const policy = new ContentPolicy({ db: instance.db, clock, settings: instance.settings });
  const ingestion = new IngestionService({
    db: instance.db,
    clock,
    ids,
    log,
    text,
    ai,
    terms,
    config: config.ingestion,
    // The built-in knowledge modules (D23): fiction's `narrative` (M16) and philosophy's `ideas` (M21). Tests may pass their own.
    facets: opts.facets ?? builtinFacets,
    classifications: (bookId) => policy.entities(bookId),
    backup: (reason) => instance.backups.backupNow("pre-destructive", reason),
  });
  const passages = new PassageIndex({
    db: instance.db,
    clock,
    log,
    text,
    layer: ai.layer,
    autoTier: config.ingestion.autoTier,
    jobs: ingestion.jobs,
    idle: () => ingestion.runner.idle(),
  });
  ingestion.passages = passages;
  // New text, from a first import or a re-import, gets passages, a term index and knowledge; a deleted
  // book loses them all (LibraryEvents: every derived thing handles all four events).
  events.on("book.ready", ({ bookId }) => {
    passages.bookReady(bookId);
    ingestion.bookReady(bookId);
  });
  events.on("book.contentVersionChanged", ({ bookId }) => {
    passages.bookReady(bookId);
    ingestion.contentVersionChanged(bookId);
  });
  events.on("book.profileChanged", ({ bookId }) => ingestion.profileChanged(bookId));
  events.on("book.deleted", ({ bookId }) => {
    passages.bookDeleted(bookId);
    ingestion.bookDeleted(bookId);
    terms.bookDeleted(bookId);
    policy.bookDeleted(bookId);
  });
  ai.providers.onBindingChange = (role) => {
    if (role === "embed") passages.embedBindingChanged();
    else ingestion.bindingChanged(role);
  };
  health.register("ai", () =>
    ai.bundled.available()
      ? { status: "ok" }
      : { status: "warn", detail: "the bundled embedding model is not installed: books stay readable, not searchable" },
  );
  imports.resume();
  passages.resume();
  ingestion.resume();

  // The boundary (M12). The term index is rebuilt from canonical text for every new content version (a
  // `terms` job) and dropped with a deleted book; cached future-term sets are dropped whenever terms or
  // exemptions change. Knowledge comes from ingestion's store (M15).
  const voiceKinds = ingestion.facets.voiceKinds();
  const bounded = new BoundedData({
    view: (bookId, version) => text.view(bookId, version),
    knowledge: ingestion.knowledge.source(),
    ...(voiceKinds.size
      ? { voiceKinds: new Set(["narrative.character", "lives.person", "case.person", ...voiceKinds]) }
      : {}),
    horizons: (id) => ingestion.facets.horizon(id),
    authors: (bookId) => policy.author(bookId),
    terms: (bookId, version) => terms.terms(text.view(bookId, version)),
    exemptions: (bookId) => terms.exemptions(bookId),
    // Recorded pairs (admin and evals) and the pairs facets derive from served knowledge (FIC-6).
    reveals: (bookId, version) => [...terms.reveals(bookId, version), ...ingestion.knowledge.reveals(bookId, version)],
    passages: async (bookId, query, k, within, turn) => {
      const r = await passages.searchUnbounded(bookId, query, { limit: k, within, ...(turn ? { turn } : {}) });
      return r.status === "ok" ? { status: "ok", contentVersion: r.contentVersion, hits: r.hits } : r;
    },
  });
  terms.onChange = (bookId) => {
    bounded.invalidate();
    ingestion.knowledge.invalidate(bookId);
  };
  const boundary = new BoundaryService({
    db: instance.db,
    text,
    reading,
    clock,
    log,
    toleranceChars: config.sync.frontierToleranceChars,
  });

  // Conversations (M14): stored turns are the history source context assembly reads (BND-33).
  const conversationStore = new ConversationStore({ db: instance.db, clock, ids });
  const interrupted = conversationStore.failInterrupted();
  if (interrupted > 0) log.warn("turns cut off by a restart were marked failed", { count: interrupted });

  // Context assembly (M13): the one engine every voice surface uses, and kept traces (BND-42 to BND-44).
  const engine = new Assembler({
    bounded,
    wholeText: () => config.conversation.wholeText,
    history: (conversationId, limit) => conversationStore.history(conversationId, limit),
    classifier: new KindClassifier(async (texts, turn) => {
      // The question is embedded once per turn and space: retrieval reuses this vector (AI-19, AI-20).
      const embed = (all: string[]): Promise<{ vectors: Float32Array[]; spaceId: string }> =>
        ai.layer.embed({ purpose: "context-kind", ...turnFields(turn) }, { texts: all, inputType: "query" });
      if (texts.length !== 1) return embed(texts);
      const r = await queryVector(turn, ai.layer.embedSpace().id, texts[0]!, embed);
      return { vectors: [r.vector], spaceId: r.spaceId };
    }),
    count: {
      model: () => ai.layer.capabilities("chat").id,
      fn: (t) => ai.layer.countTokens("chat", [{ kind: "context", text: t }]),
      method: "provider",
    },
    window: () => {
      try {
        const m = ai.layer.capabilities("chat");
        return { contextWindow: m.contextWindow, maxOutput: m.maxOutput };
      } catch {
        return null;
      }
    },
    searchable: (bookId) => passages.capability(bookId).tier === "searchable",
  });
  const traces = new TraceStore({
    db: instance.db,
    clock,
    ids,
    retentionDays: () => config.context.traceRetentionDays,
    devFullText: () => config.context.traceFullText && !config.production,
    userTracing: (userId) => sync.byScope(userId, "preferences", "user")?.body?.["contextTracing"] === true,
  });
  events.on("book.deleted", ({ bookId }) => traces.bookDeleted(bookId));
  events.on("book.deleted", ({ bookId }) => engine.forget(bookId));
  ingestion.knowledge.onChange = (bookId) => engine.forget(bookId);
  const toLocator = (bookId: string, p: Point, version: string): Locator | null => {
    try {
      return text.locatorOf(bookId, p, version);
    } catch {
      return null;
    }
  };
  /** The page a client says is on screen, as points in the current text; null when it is not a page there. */
  const hintPoints = (hint: PositionHint): { start: Point; end: Point } | null => {
    try {
      const now = text.view(hint.bookId).contentVersion;
      const from = hint.contentVersion ?? now;
      const at = (l: Locator): Point | undefined => {
        const p = text.toPoint(hint.bookId, l, from);
        return from === now ? p : text.remapPoint(hint.bookId, from, now, p, "down");
      };
      const start = at(hint.range.start);
      const end = at(hint.range.end);
      // A reversed range is not a page: refused rather than read as the frontier.
      return start && end && comparePoints(start, end) <= 0 ? { start, end } : null;
    } catch {
      return null;
    }
  };
  const conversations = new ConversationEngine({
    store: conversationStore,
    boundary,
    bounded,
    assembler: engine,
    ai: ai.layer,
    records: ai.records,
    traces,
    templates: new Templates(),
    // The book voice speaks from the facets' recap and dossier snapshots (FIC-3), in the stances they add;
    // the author and an entity speak as a facet declares, when the real-person rules allow it (CONV-35).
    voiceDeclarations: (v) => {
      if (v.kind === "entity")
        return entityVoiceDeclaration(v, ingestion.facets.voiceFor(v.entityKind ?? ""), policy.effective(v.bookId));
      const enabled = ingestion.enabledFacets(v.bookId);
      return v.kind === "book"
        ? bookVoiceDeclaration(v, ingestion.facets.bookVoiceSnapshots(), ingestion.facets.voicesFor("book", enabled))
        : authorVoiceDeclaration(
            v,
            ingestion.facets.voicesFor("author", enabled)[0],
            policy.effective(v.bookId),
            policy.authorKnown(v.bookId),
          );
    },
    peoplePolicy: (bookId) => policy.effective(bookId),
    voiceAllowed: (bookId, identity, stance) => voiceAllowed(policy.effective(bookId), identity, stance),
    outsideInArguments: () => instance.settings.get("conversation.outsideInArguments"),
    outsideInExplanations: () => instance.settings.get("conversation.outsideInExplanations"),
    perpetratorAuthor: (bookId) => policy.perpetratorAuthor(bookId),
    hidesUnreachedTitles: (userId) => {
      const own = sync.byScope(userId, "preferences", "user")?.body?.["hideUnreachedTitles"];
      return typeof own === "boolean" ? own : null;
    },
    translators: (bookId) => policy.translators(bookId),
    knowledgeReady: (bookId) => ingestion.capability(bookId).tier === "full",
    unitAt: (bookId, version, p) => {
      try {
        return text.view(bookId, version).unitNamed(p);
      } catch {
        return null;
      }
    },
    unit: (bookId, unitId) => {
      const v = text.view(bookId);
      const u = v.units.find((x) => x.id === unitId);
      return u ? v.unitNamed({ seq: u.startSeq, offset: 0 }) : null;
    },
    unitStart: (bookId, unitId) => {
      const u = text.view(bookId).units.find((x) => x.id === unitId);
      return u ? { seq: u.startSeq, offset: 0 } : null;
    },
    clock,
    log,
    limits: config.conversation,
    crisisResources: () => instance.settings.get("safety.crisisResources"),
    outsideKnowledge: () => instance.settings.get("conversation.outsideKnowledge"),
    bookTitle: (bookId) =>
      (instance.db.prepare(`SELECT title FROM books WHERE id = ?`).get(bookId) as { title: string | null } | undefined)
        ?.title ?? "this book",
    wellKnown: (bookId) =>
      instance.db.prepare(`SELECT 1 FROM books WHERE id = ? AND well_known = 1`).get(bookId) !== undefined,
    // Asked again before more of an answer is released, so a disabled account's answer stops too.
    canAccess: (userId, bookId) =>
      getUser(instance.db, userId)?.status === "active" && canAccess(instance.db, userId, bookId),
    // A selection's place is the block's own position: apparatus is not rounded to a counting point
    // (B6), so a selected note is read as that note.
    toPoint: (bookId, loc) => {
      const v = text.view(bookId);
      const seq = v.blocks.findIndex((x) => x.id === loc.blockId);
      if (seq < 0 || loc.offset > v.blocks[seq]!.text.length) throw new Error("the place is not in the book");
      return { seq, offset: loc.offset };
    },
    hintPoints,
    toLocator,
    searchable: (bookId) => passages.capability(bookId).tier === "searchable",
    budget: () => ai.budgets.instance(),
  });
  events.on("book.deleted", ({ bookId }) => conversationStore.bookDeleted(bookId));
  // Turn stamps, selections and citations follow a new content version (stamps round up, LIB-45).
  events.on("book.contentVersionChanged", ({ bookId, from, to }) => {
    setImmediate(() => {
      try {
        remapConversations({
          store: conversationStore,
          text: {
            remapPoint: (b, f, t, p, dir) => text.remapPoint(b, f, t, p, dir),
            // The notebook's anchor remapper, by text and context; points stay block positions (B6).
            remapRange: (b, f, t, r) => {
              const range = { start: text.locatorOf(b, r.start, f), end: text.locatorOf(b, r.end, f) };
              const [res] = text.remap(b, f, t, [{ range, selector: text.makeSelector(b, range, f) }]);
              if (!res?.range || res.status === "orphaned") return undefined;
              const blocks = text.view(b, t).blocks;
              const at = (l: Locator): Point | undefined => {
                const seq = blocks.findIndex((x) => x.id === l.blockId);
                return seq < 0 ? undefined : { seq, offset: l.offset };
              };
              const start = at(res.range.start);
              const end = at(res.range.end);
              return start && end ? { start, end } : undefined;
            },
          },
          bookId,
          from,
          to,
        });
      } catch (e) {
        log.error("conversation remap failed", { bookId, error: (e as Error).message });
      }
    });
  });

  // Views of what the book has said so far (EXP-18, WEB-58): stored knowledge through the bounded layer.
  const elements: ElementDeps = {
    bounded,
    toLocator,
    aboutTypes: () => ingestion.facets.aboutTypes(),
    snapshotKinds: () => ingestion.facets.bookVoiceSnapshots(),
    log,
  };
  const ownNotes = (userId: string, bookId: string): OwnNote[] =>
    annotations.list(userId, bookId).items.flatMap((x) => {
      const anchor = parseAnchor(x.body["anchor"]);
      // No point: the place is lost, or not yet found in the current text.
      if (!anchor || !x.point) return [];
      const note = x.body["noteText"];
      return [
        {
          id: x.id,
          createdAt: x.createdAt,
          kind: String(x.body["kind"]),
          quote: anchor.quote.exact,
          note: typeof note === "string" && note.trim() ? note : null,
          range: anchor.range,
        },
      ];
    });
  const inBounds = (b: Boundary, bookId: string, range: TextRange): boolean => {
    try {
      return bounded.containsRange(b, bookId, {
        start: text.toPoint(bookId, range.start),
        end: text.toPoint(bookId, range.end),
      });
    } catch {
      return false;
    }
  };

  const shutdown = new AbortController();
  const idempotency = new IdempotencyStore(instance.db, clock);
  const routes = [
    ...systemRoutes({
      instance,
      config,
      clock,
      health,
      idempotency,
      startedAt,
      warnings,
      chatAvailable: () => ai.layer.available("chat").ok,
    }),
    ...accountRoutes({ accounts, config, warnings, budgets: ai.budgets }),
    ...aiRoutes({ ai, passages, accounts, capability: (bookId) => ingestion.capability(bookId) }),
    ...ingestionRoutes({ ingestion, db: instance.db }),
    ...policyRoutes({
      db: instance.db,
      policy,
      settings: instance.settings,
      accounts,
      people: (bookId) => {
        const decided = policy.entities(bookId);
        return ingestion
          .people(bookId)
          .map((p) => ({ ...p, policyRole: p.policyRole ?? null, source: decided.has(p.id) ? "admin" : "default" }));
      },
      onPeopleChanged: (bookId) => ingestion.knowledge.invalidate(bookId),
    }),
    ...bookRoutes({
      db: instance.db,
      clock,
      library,
      settings: instance.settings,
      accounts,
      samples,
      maxImagePixels: config.library.maxImagePixels,
      maxUploadBytes: config.library.maxUploadBytes,
    }),
    ...importerRoutes({ db: instance.db, importers, settings: instance.settings, accounts }),
    ...importRoutes({ imports, text, dataDir: config.paths.data, maxUploadBytes: config.library.maxUploadBytes }),
    ...syncRoutes({ db: instance.db, sync, reading, activity, settings: instance.settings }),
    ...notebookRoutes({ annotations, clock }),
    ...boundaryRoutes({ boundary, terms, canAccess: (userId, bookId) => canAccess(instance.db, userId, bookId) }),
    ...contextRoutes({
      traces,
      engine,
      boundary,
      canAccess: (userId, bookId) => canAccess(instance.db, userId, bookId),
      voice: (b, voiceId, stance) => conversations.voiceAt(b, voiceId, stance),
    }),
    ...conversationRoutes({ engine: conversations }),
    ...explorerRoutes({
      boundary,
      page: hintPoints,
      who: (b, selected) => whoIs({ ...elements, speaking: (x) => conversations.speaking(x) }, b, selected),
      recap: (b) => recapOf({ ...elements, notes: ownNotes, inBounds }, b),
    }),
    ...devRoutes({ config, db: instance.db, sessions }),
    ...(opts.extraRoutes?.({ instance }) ?? []),
  ];
  const router = new Router(routes);
  const publicOrigin = derive(config).publicOrigin;
  const webDir = opts.webDir === undefined ? defaultWebBuild : opts.webDir;
  const web = webDir === null ? null : await loadWebApp(webDir, publicOrigin, config.server.maxBodyBytes);
  if (webDir !== null && !web) log.warn("the web app is not built: serving the API only", { code: "boot.no-web" });
  let apiOrigin = publicOrigin;
  const server = createHttpServer({
    web,
    internalKey: randomBytes(32).toString("base64url"),
    apiOrigin: () => apiOrigin,
    router,
    log,
    clock,
    ids,
    trustedProxies: trustedProxyList(config.server.trustedProxies),
    maxBodyBytes: config.server.maxBodyBytes,
    rateLimiter: new RateLimiter(clock),
    limits: config.rateLimit,
    authenticate: opts.authenticate ?? ((req) => sessions.authenticate(req)),
    setupComplete: () => accounts.setupComplete(),
    canAccessBook: (userId, bookId) => canAccess(instance.db, userId, bookId),
    publicOrigin,
    shutdown: shutdown.signal,
    streams: sessions.streams,
    onUntrustedProxy: (peer) => {
      const w = `a request from ${peer} carried a forwarded address, but ${peer} is not in LORE_SERVER__TRUSTED_PROXIES; if it is your proxy, add it, or all visitors share one sign-in limit`;
      warnings.push(w);
      log.warn(w, { code: "http.untrusted-proxy" });
    },
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(config.server.port, config.server.host, () => {
      server.off("error", reject);
      resolve();
    });
  });
  apiOrigin = loopbackOrigin(server.address() as AddressInfo);
  if (opts.scheduler !== false) instance.backups.startScheduler();
  // Expired sessions and finished throttle windows are purged hourly (SRV-22).
  const purge = (): void => {
    try {
      const n = sessions.purge();
      accounts.throttle.purge();
      ai.records.prune(config.ai.callRecordRetentionDays);
      passages.pruneCache();
      traces.purge();
      conversationStore.purge();
      void ingestion
        .purgeSuperseded()
        .catch((e: unknown) => log.warn("superseded run purge failed", { error: (e as Error).message }));
      void imports.expire().catch((e: unknown) => log.warn("import expiry failed", { error: (e as Error).message }));
      // Never between a backup's snapshot and its manifest (SRV-O1 b): the backup queue runs one at a time.
      void instance.backups
        .exclusive(() =>
          collectBookFiles({
            db: instance.db,
            dataDir: config.paths.data,
            backupsDir: config.paths.backups,
            now: clock.now(),
          }),
        )
        .catch((e: unknown) => log.warn("book file collection failed", { error: (e as Error).message }));
      sync.purgeTombstones(config.sync.tombstoneRetentionDays);
      reading.purge(config.activity.retentionDays);
      if (n > 0) log.debug("purged sessions", { count: n });
    } catch (e) {
      log.warn("session purge failed", { error: (e as Error).message });
    }
  };
  purge();
  const purgeTimer = setInterval(purge, 3600 * 1000);
  purgeTimer.unref();

  // Startup summary, secrets redacted (SRV-14).
  log.info("lore started", {
    version: serverVersion,
    schemaVersion: instance.schemaVersion,
    instanceId: instance.instanceId,
    publicUrl: config.publicUrl,
    listening: `${config.server.host}:${(server.address() as AddressInfo).port}`,
    paths: {
      data: config.paths.data,
      backups: config.paths.backups,
      config: config.paths.configFile,
      database: config.paths.database,
    },
    features: { aiConversation: ai.layer.available("chat").ok, signIn: true, setupComplete: accounts.setupComplete() },
    warnings,
    config: redactedSummary(config),
  });

  let stopping: Promise<void> | undefined;
  const stop = (reason = "stop"): Promise<void> =>
    (stopping ??= (async () => {
      log.info("shutting down", { reason, graceSeconds: config.server.shutdownGraceSeconds });
      shutdown.abort(); // ends SSE streams with a final event, refuses new requests
      instance.backups.stopScheduler();
      clearInterval(purgeTimer);
      const closed = new Promise<void>((resolve) => server.close(() => resolve()));
      server.closeIdleConnections();
      const grace = new Promise<void>((resolve) =>
        setTimeout(() => {
          server.closeAllConnections();
          resolve();
        }, config.server.shutdownGraceSeconds * 1000).unref(),
      );
      await Promise.race([closed, grace]);
      await importers.close();
      await imports.close();
      await passages.close();
      await ingestion.close();
      await ai.bundled.close();
      await instance.backups.idle();
      try {
        checkpoint(instance.db);
      } catch (e) {
        log.warn("WAL checkpoint at shutdown failed", { error: (e as Error).message });
      }
      instance.close();
      log.info("stopped", { reason });
    })());

  return {
    instance,
    server,
    router,
    health,
    accounts,
    imports,
    library,
    samples,
    importers,
    text,
    events,
    sync,
    reading,
    activity,
    annotations,
    ai,
    passages,
    ingestion,
    boundary,
    bounded,
    terms,
    engine,
    traces,
    conversations,
    conversationStore,
    port: () => (server.address() as AddressInfo).port,
    stop,
  };
}

/** The origin that reaches this server from inside the process. */
function loopbackOrigin(a: AddressInfo): string {
  if (a.address === "0.0.0.0") return `http://127.0.0.1:${a.port}`;
  if (a.address === "::") return `http://[::1]:${a.port}`;
  return a.family === "IPv6" ? `http://[${a.address}]:${a.port}` : `http://${a.address}:${a.port}`;
}
