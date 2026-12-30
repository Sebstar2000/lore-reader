// SPDX-License-Identifier: AGPL-3.0-only
// End-to-end fixtures (WEB-57): every test gets its own Lore server, started in process from the built web
// app with a fresh data directory, seeded by the server's test harness. The browser may talk only to that
// instance (WEB-5, P6), every page is checked with axe-core (web-app section 10 item 6), and no console
// error (a Content Security Policy violation included) goes unnoticed.
import { createServer } from "node:net";
import path from "node:path";
import AxeBuilder from "@axe-core/playwright";
import { test as base, expect, type Page } from "@playwright/test";
import type { App } from "../../server/src/app.ts";
import {
  completeTestSetup,
  cookieFor,
  seedUser,
  startTestApp,
  testEnv,
  testPassword,
  type TestEnv,
} from "../../server/src/testing/harness.ts";
import type { ChatRequest } from "../../server/src/ai/adapters/adapter.ts";
import { chatModel, FakeAdapter, type Scripted } from "../../server/src/testing/ai.ts";
import { essaysEpub } from "../../server/src/testing/ideas.ts";
import { fakeSource, importerEnv } from "../../server/src/testing/importers.ts";
import { demoNarrative, demoResponder } from "../../server/src/testing/ingestion.ts";
import { api, importBook, readingBasis } from "../../server/src/testing/library.ts";
import { narrativeResponder, syntheticCast } from "../../server/src/testing/narrative.ts";
import { synthetic } from "../../server/src/testing/story-world.ts";

export { expect, testPassword };

export const setupToken = "e2e-setup-token-0123456789abcdef";

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const s = createServer();
    s.once("error", reject);
    s.listen(0, "127.0.0.1", () => {
      const port = (s.address() as { port: number }).port;
      s.close(() => resolve(port));
    });
  });
}

export interface Lore {
  app: App;
  origin: string;
  /** Create a live invite as the admin and return its link. */
  invite(role?: "member" | "admin"): Promise<string>;
  /** Import the bundled sample book into the library as the admin; returns its book id. */
  sampleBook(): Promise<string>;
  /**
   * Import the project's own short story as the admin and prepare its story knowledge with the scripted
   * extraction; chat answers with `respond`. Returns its book id. No request leaves the process.
   */
  storyBook(respond: (req: ChatRequest) => Scripted): Promise<string>;
  /** Put a user at the end of the first block that holds `quote`, their last visit `daysAgo` days ago; returns the `at` there. */
  readTo(username: string, bookId: string, quote: string, daysAgo?: number): Promise<string>;
  /** Import an invented book of essays by one author, with the `searchable` option ready for its author to answer; returns its book id. */
  essays(): Promise<string>;
  /** Set up a stand-in chat provider that answers with `respond`; no request leaves the process. */
  bindChat(respond: (req: ChatRequest) => Scripted): void;
  /**
   * Put a stand-in model for chat, extraction and judging in the catalogue, answered in process by the
   * stand-in narrative facet's responder. Providers and bindings are left to the test (the AI admin pages).
   */
  fakeModel(): void;
  /** Plan a run of the stand-in narrative facet for a book, waiting for approval; returns the job id. */
  planFacet(bookId: string): string;
  /** Bind "preparing books" to a stand-in model with no data notes to acknowledge (call fakeModel first). */
  bindExtract(): void;
}

interface Options {
  /** Whether first-run setup is already done (an admin `admin` and a member `reader` exist). */
  setupDone: boolean;
  /** The host Lore is configured for; the browser always opens `localhost`. */
  publicHost: string;
  /** The web build to serve: `build`, or `build-pseudo` for the pseudo-locale checks (WEB-54). */
  webBuild: string;
  /** Register the stand-in narrative facet module, so a book can be planned for extraction (M28a pages). */
  facets: boolean;
  /** Prepare passages for search by meaning on import, as a real instance does (see `essays`). */
  searchable: boolean;
}

export const test = base.extend<Options & { lore: Lore; axe: (page: Page) => Promise<void> }>({
  setupDone: [true, { option: true }],
  publicHost: ["localhost", { option: true }],
  webBuild: ["build", { option: true }],
  facets: [false, { option: true }],
  searchable: [false, { option: true }],
  lore: async ({ setupDone, publicHost, webBuild, facets, searchable }, use) => {
    const fake = new FakeAdapter();
    // A free port is found, released and then listened on, so a parallel worker can take it in between:
    // on EADDRINUSE the instance is thrown away and started again on another port.
    const start = async (): Promise<{ t: TestEnv; app: App; origin: string }> => {
      const port = await freePort();
      const origin = `http://${publicHost}:${port}`;
      const t = testEnv(
        // Public-domain importers reach a fake source in process, never the network.
        {
          LORE_PUBLIC_URL: origin,
          LORE_SERVER__PORT: String(port),
          LORE_SETUP_TOKEN: setupToken,
          ...importerEnv,
          ...(searchable ? { LORE_INGESTION__AUTO_TIER: "searchable" } : {}),
        },
        new Date().toISOString(),
      );
      const app = await startTestApp(t, {
        setup: "pending",
        importerTransport: fakeSource().transport,
        importerSleep: () => Promise.resolve(),
        ai: { adapters: { "openai-compatible": fake }, sleep: async () => {} },
        ...(facets ? { facets: [demoNarrative] } : {}),
        webDir: path.resolve(import.meta.dirname, "..", webBuild),
        beforeServe: async (instance) => {
          if (!setupDone) return;
          await completeTestSetup(instance.db, t);
          await seedUser(instance.db, t, "reader", "member", "reader@example.org");
        },
      }).catch((e: unknown) => {
        t.cleanup();
        throw e;
      });
      return { t, app, origin };
    };
    let started: { t: TestEnv; app: App; origin: string } | null = null;
    for (let attempt = 1; !started; attempt++) {
      try {
        started = await start();
      } catch (e) {
        if (attempt >= 5 || (e as { code?: string }).code !== "EADDRINUSE") throw e;
      }
    }
    const { t, app, origin } = started;
    const admin = () => {
      const id = (app.instance.db.prepare(`SELECT id FROM users WHERE username = 'admin'`).get() as { id: string }).id;
      return app.accounts.sessions.create(id, "cookie").token;
    };
    const adminId = () =>
      (app.instance.db.prepare(`SELECT id FROM users WHERE username = 'admin'`).get() as { id: string }).id;
    const lore: Lore = {
      app,
      origin,
      sampleBook: async () => (await app.samples.import("stevenson-jekyll-hyde", adminId())).bookId,
      essays: async () => {
        // Passages are embedded by the stand-in, so the test needs no model on disk.
        const p = app.ai.providers.create({ name: "fake-embed", baseUrl: "http://127.0.0.1:9/v1" });
        app.ai.providers.setSecret(p.id, "test-key");
        app.ai.catalogue.put(
          chatModel("fake:embed", {
            roles: ["embed"],
            prices: { input: 0, output: 0 },
            embedding: { dimensions: 8, normalisation: "l2", revision: "r1", maxInputTokens: 512 },
          }),
        );
        app.ai.providers.bind({ role: "embed", providerId: p.id, modelId: "fake:embed" }, null);
        const headers = { ...cookieFor(app, adminId()), origin };
        const r = await importBook({ app, headers }, essaysEpub(), "garden.epub");
        await app.ingestion.runner.idle();
        return r.result!.bookId;
      },
      storyBook: async (respond) => {
        const story = narrativeResponder(syntheticCast).respond;
        fake.respond = (req) => (req.schema ? story(req) : respond(req));
        const p = app.ai.providers.create({ name: "fake", baseUrl: "http://127.0.0.1:9/v1" });
        app.ai.providers.setSecret(p.id, "test-key");
        app.ai.catalogue.put(chatModel("fake:chat-a", { contextWindow: 200_000 }));
        for (const role of ["chat", "extract", "judge"] as const)
          app.ai.providers.bind({ role, providerId: p.id, modelId: "fake:chat-a" }, null);
        const client = { app, headers: { cookie: `${app.accounts.sessions.cookieName}=${admin()}`, origin } };
        const bookId = (await importBook(client, synthetic(), "lamplighter.txt")).result!.bookId;
        await app.ingestion.runner.idle();
        app.ingestion.schedule(bookId, "narrative", { by: adminId(), approve: true });
        await app.ingestion.runner.idle();
        expect(app.ingestion.jobs.latest(bookId, "extract", "narrative")?.state).toBe("succeeded");
        return bookId;
      },
      readTo: async (username, bookId, quote, daysAgo = 0) => {
        const db = app.instance.db;
        const { id } = db.prepare(`SELECT id FROM users WHERE username = ?`).get(username) as { id: string };
        const token = app.accounts.sessions.create(id, "cookie").token;
        const client = { app, headers: { cookie: `${app.accounts.sessions.cookieName}=${token}`, origin } };
        const view = app.text.view(bookId);
        const blk = view.blocks.find((b) => view.counts(b.seq) && b.text.includes(quote))!;
        const res = await api(client, "POST", `/api/v1/books/${bookId}/reading/mark-read`, {
          expectedOwner: id,
          basis: await readingBasis(client, id, bookId),
          contentVersion: view.contentVersion,
          locator: { blockId: blk.id, offset: blk.text.length },
        });
        expect(res.status, JSON.stringify(res.json)).toBe(200);
        const at = new Date(Date.now() - daysAgo * 86_400_000).toISOString();
        db.prepare(
          `UPDATE sync_records SET updated_at = ? WHERE owner_id = ? AND type = 'readingState' AND book_id = ?`,
        ).run(at, id, bookId);
        return `${blk.id}.0`;
      },
      bindChat: (respond) => {
        fake.respond = respond;
        const p = app.ai.providers.create({ name: "fake", baseUrl: "http://127.0.0.1:9/v1" });
        app.ai.providers.setSecret(p.id, "test-key");
        app.ai.catalogue.put(chatModel("fake:chat-a"));
        app.ai.providers.bind({ role: "chat", providerId: p.id, modelId: "fake:chat-a" }, null);
      },
      fakeModel: () => {
        const demo = demoResponder().respond;
        // A provider test asks for a plain reply; extraction steps always carry a schema.
        fake.respond = (req) => (req.schema ? demo(req) : { text: "ready" });
        // Hosted models' data notes are usually "opt-out", which needs the admin's acknowledgement (AI-36).
        const data = { trainsOnInputs: "opt-out" as const, retention: "30 days", checkedAt: "2026-12-01" };
        app.ai.catalogue.put(chatModel("fake:chat-a", { data }));
        app.ai.catalogue.put(chatModel("fake:chat-b", { data }));
      },
      bindExtract: () => {
        const p = app.ai.providers.create({ name: "Hosted test", baseUrl: "https://ai.example.org/v1" });
        app.ai.providers.setSecret(p.id, "test-key");
        app.ai.catalogue.put(chatModel("fake:extract"));
        app.ai.providers.bind({ role: "extract", providerId: p.id, modelId: "fake:extract" }, null);
      },
      planFacet: (bookId) => {
        const job = app.ingestion.schedule(bookId, "narrative", { by: adminId() });
        expect(job?.state).toBe("estimated");
        return job!.id;
      },
      invite: async (role = "member") => {
        const res = await fetch(`${origin}/api/v1/admin/invites`, {
          method: "POST",
          headers: {
            cookie: `${app.accounts.sessions.cookieName}=${admin()}`,
            origin,
            "content-type": "application/json",
          },
          body: JSON.stringify({ role }),
        });
        expect(res.status).toBe(201);
        return ((await res.json()) as { url: string }).url;
      },
    };
    await use(lore);
    await app.stop("test");
    t.cleanup();
  },
  baseURL: async ({ lore }, use) => use(`http://localhost:${lore.app.port()}`),
  page: async ({ page, baseURL, javaScriptEnabled, browserName }, use) => {
    const instance = new URL(baseURL!).origin;
    const foreign: string[] = [];
    const errors: string[] = [];
    page.on("request", (r) => {
      const u = new URL(r.url());
      if (u.protocol !== "data:" && u.protocol !== "blob:" && u.origin !== instance) foreign.push(r.url());
    });
    // Leaving a page while its scripts still load aborts their imports, which WebKit and Firefox report as
    // console errors without always reporting the request as aborted. Such a message is accepted only if the
    // module it names really loads (checked after the test), so a missing or broken script still fails. Any
    // other failed request, and any failed response for a page's resources, is an error. Refused form posts
    // answer 4xx by design, and each test checks the status of the pages it opens.
    // Firefox sometimes wraps the console text as [JavaScript Error: "TypeError: …" {file: …}].
    const importFailed =
      /^(?:TypeError: Importing a module script failed\.|(?:TypeError: )?error loading dynamically imported module: (\S+))$/;
    const firefoxWrapped = /^\[JavaScript Error: "(.*)"(?: \{.*\})?\]$/s;
    const importsToCheck: (string | undefined)[] = [];
    // Firefox also reports a navigation that cuts off a page's pending work as a bare "undefined", with no
    // message or stack to tell it from anything else, so only there is that text let through.
    const report = (raw: string): void => {
      const text = firefoxWrapped.exec(raw)?.[1] ?? raw;
      if (text.startsWith("Failed to load resource")) return;
      if (browserName === "firefox" && text === "undefined") return;
      const m = importFailed.exec(text);
      if (m) importsToCheck.push(m[1]);
      else errors.push(text);
    };
    page.on("requestfailed", (r) => {
      const failure = r.failure()?.errorText ?? "";
      // With scripts off, the browser refuses the page's script preloads by design.
      if (javaScriptEnabled === false && r.resourceType() === "script") return;
      if (!/abort|cancel/i.test(failure)) errors.push(`request failed: ${r.url()} ${failure}`);
    });
    // Firefox names a logged object that is not an Error, such as a cancelled request's DOMException, only as
    // "JSHandle@object". Its own words are read from the page. Where that page has been left there is nothing
    // to read, and it is the same cut-off work as the bare "undefined" above.
    const unread: Promise<void>[] = [];
    page.on("console", (m) => {
      if (m.type() !== "error") return;
      const [thing] = m.args();
      if (browserName !== "firefox" || m.text() !== "JSHandle@object" || !thing) return report(m.text());
      unread.push(
        thing
          .evaluate((x) => `${String(x)} ${JSON.stringify(x)}`)
          .then(report, (e: unknown) => {
            const why = String(e);
            if (!/context was destroyed|navigat|has been closed|JSHandle is disposed/i.test(why))
              errors.push(`unreadable console error: ${why}`);
          }),
      );
    });
    page.on("pageerror", (e) => report(e.message));
    page.on("response", (r) => {
      if (r.request().resourceType() !== "document" && r.request().method() === "GET" && r.status() >= 400) {
        errors.push(`${r.status()} ${r.url()}`);
      }
    });
    await use(page);
    await Promise.all(unread);
    for (const url of importsToCheck) {
      // WebKit's message names no module; a script that is really missing shows as a failed response.
      if (url === undefined) continue;
      const r = await page.request.get(url);
      if (!r.ok()) errors.push(`module failed to load: ${url} (${r.status()})`);
    }
    expect(foreign, "requests to another origin (WEB-5)").toEqual([]);
    expect(errors, "console errors").toEqual([]);
  },
  // axe runs inside the page, so only where scripts run; the noscript projects render the same markup.
  axe: async ({ javaScriptEnabled }, use) => {
    await use(async (page) => {
      if (javaScriptEnabled === false) return;
      const results = await new AxeBuilder({ page })
        .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
        .analyze();
      const serious = results.violations.filter((v) => v.impact === "serious" || v.impact === "critical");
      expect(serious.map((v) => `${v.id}: ${v.help} (${v.nodes.map((n) => n.target.join(" ")).join(", ")})`)).toEqual(
        [],
      );
    });
  },
});

/** Select the first occurrence of `text` on the page on screen, as a reader's drag does. */
async function select(page: Page, text: string): Promise<void> {
  const frame = page.frameLocator('iframe[title="Book text"]');
  await frame.locator("body").evaluate((body, wanted) => {
    const doc = body.ownerDocument;
    const walk = doc.createTreeWalker(body, NodeFilter.SHOW_TEXT);
    for (let n = walk.nextNode(); n; n = walk.nextNode()) {
      const i = n.textContent!.indexOf(wanted);
      if (i < 0) continue;
      const r = doc.createRange();
      r.setStart(n, i);
      r.setEnd(n, i + wanted.length);
      const box = r.getBoundingClientRect();
      if (box.width === 0 || box.left < 0 || box.left >= doc.defaultView!.innerWidth) continue;
      const s = doc.getSelection()!;
      s.removeAllRanges();
      s.addRange(r);
      return;
    }
    throw new Error(`"${wanted}" is not on the page`);
  }, text);
}

/** Select `text` and press a button of its toolbar, with a key when one is given. Opening or closing a panel lays the page out again, which drops a selection. */
export async function selectAnd(page: Page, text: string, button: string, key?: string): Promise<void> {
  const press = page.getByRole("toolbar").getByRole("button", { name: button });
  await expect(async () => {
    await select(page, text);
    if (key) await press.press(key, { timeout: 1_500 });
    else await press.click({ timeout: 1_500 });
  }).toPass({ timeout: 15_000 });
}
