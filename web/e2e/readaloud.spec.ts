// SPDX-License-Identifier: AGPL-3.0-only
// M26: device read-aloud on the web (WEB-39, audio AUD-40 to AUD-44, ENG-33 to ENG-36). Browsers in CI have
// no speech voices, so the page gets a stand-in for the Web Speech API that speaks instantly and reports word
// boundaries as a real voice does; everything else is the real reader, engine and server. "Done when": a
// fixture chapter is read aloud with word highlighting, and the frontier advances by block.
import type { Page, Request } from "@playwright/test";
import { expect, test, testPassword } from "./lore.ts";

/** A stand-in speech engine. `words: false` is a voice with no word callbacks; `lang` its language. */
async function fakeSpeech(page: Page, o: { words?: boolean; lang?: string } = {}): Promise<void> {
  await page.addInitScript(
    ({ words, lang }) => {
      type U = {
        text: string;
        rate: number;
        lang: string;
        voice: unknown;
        onstart?: () => void;
        onboundary?: (e: { name: string; charIndex: number }) => void;
        onend?: () => void;
        onerror?: (e: { error: string }) => void;
      };
      const w = window as unknown as { __spoken: { text: string; rate: number }[] };
      w.__spoken = [];
      let timers: number[] = [];
      const voice = { voiceURI: "fake-voice", name: "Test voice", lang, default: true, localService: true };
      class Utterance {
        text: string;
        rate = 1;
        lang = "";
        voice: unknown = null;
        constructor(text: string) {
          this.text = text;
        }
      }
      const synth = {
        speaking: false,
        getVoices: () => [voice],
        addEventListener: () => {},
        removeEventListener: () => {},
        cancel() {
          for (const t of timers) clearTimeout(t);
          timers = [];
        },
        speak(u: U) {
          w.__spoken.push({ text: u.text, rate: u.rate });
          const step = 60;
          timers.push(window.setTimeout(() => u.onstart?.(), 0));
          const marks = [...u.text.matchAll(/\S+/g)];
          marks.forEach((m, i) => {
            if (words)
              timers.push(
                window.setTimeout(() => u.onboundary?.({ name: "word", charIndex: m.index! }), step * (i + 1)),
              );
          });
          timers.push(window.setTimeout(() => u.onend?.(), step * (marks.length + 1)));
        },
      };
      Object.defineProperty(window, "speechSynthesis", { value: synth, configurable: true });
      Object.defineProperty(window, "SpeechSynthesisUtterance", { value: Utterance, configurable: true });
    },
    { words: o.words ?? true, lang: o.lang ?? "en-GB" },
  );
}

async function signIn(page: Page): Promise<void> {
  await page.goto("/sign-in");
  await page.getByLabel("Username or email").fill("reader");
  await page.getByLabel("Password", { exact: true }).fill(testPassword);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Library" })).toBeVisible();
}

const frame = (page: Page) => page.frameLocator('iframe[title="Book text"]');

async function openReader(page: Page, bookId: string): Promise<void> {
  await page.goto(`/read/${bookId}`);
  await expect(page.locator('.stage[aria-busy="false"]')).toHaveCount(1, { timeout: 15_000 });
  // Compact windows hide the chrome while reading; a tap in the middle brings it back.
  if (await page.locator(".chrome-hidden").count()) {
    const box = (await page.locator('iframe[title="Book text"]').boundingBox())!;
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  }
}

/** Whether the engine paints a read-along word (Highlight API or overlay painter). */
const wordPainted = (page: Page) =>
  frame(page)
    .locator("html")
    .evaluate((html) => {
      const win = html.ownerDocument.defaultView as Window & { CSS: { highlights?: Map<string, { size: number }> } };
      const api = [...(win.CSS.highlights?.entries() ?? [])].some(
        ([k, h]) => k.endsWith("-read-along-word") && h.size > 0,
      );
      return api || !!html.ownerDocument.querySelector('[data-group="read-along-word"] div');
    });

/** Listening reports the reader sent, from the request bodies. */
function listeningReports(page: Page): { kind: string; via: string; from: unknown; to: unknown }[] {
  const out: { kind: string; via: string; from: unknown; to: unknown }[] = [];
  page.on("request", (r: Request) => {
    if (r.method() !== "POST" || !r.url().includes("/reading/reports")) return;
    const body = r.postDataJSON() as { reports: { kind: string; via: string; from: unknown; to: unknown }[] };
    out.push(...body.reports.filter((x) => x.via === "listening"));
  });
  return out;
}

test.describe("device read-aloud (M26)", () => {
  test.beforeEach(({ javaScriptEnabled }) => {
    test.skip(!javaScriptEnabled, "Read-aloud needs scripts.");
  });

  test("M26 done-when: a fixture chapter is read aloud with word highlighting, and the frontier advances by block", async ({
    page,
    lore,
    axe,
  }) => {
    test.setTimeout(120_000);
    await fakeSpeech(page);
    const bookId = await lore.sampleBook();
    await signIn(page);
    const reports = listeningReports(page);
    await openReader(page, bookId);
    await page.getByRole("button", { name: "Listen" }).click();
    const player = page.getByRole("group", { name: "Read aloud" });
    await expect(player).toBeVisible();
    await axe(page);
    await player.getByRole("button", { name: "Play" }).click();
    await expect(player.getByRole("button", { name: "Pause" })).toBeVisible();
    // Speech starts from the page on screen, sentence by sentence, and each spoken word is highlighted.
    await expect
      .poll(() => page.evaluate(() => (window as unknown as { __spoken: unknown[] }).__spoken.length))
      .toBeGreaterThan(0);
    await expect.poll(() => wordPainted(page)).toBe(true);
    // Listening counts as reading: spans of what was spoken, and the server's frontier moves.
    await expect.poll(() => reports.filter((r) => r.kind === "span").length, { timeout: 30_000 }).toBeGreaterThan(0);
    await expect
      .poll(
        async () => {
          const r = await page.request.get(`/api/v1/books/${bookId}/reading?expectedOwner=${await ownerId(page)}`);
          return ((await r.json()) as { body: { frontier: unknown } }).body.frontier;
        },
        { timeout: 30_000 },
      )
      .not.toBeNull();
    // Skipping is a jump (AUD-44).
    await player.getByRole("button", { name: "Next paragraph" }).click();
    await expect.poll(() => reports.some((r) => r.kind === "jump"), { timeout: 15_000 }).toBe(true);
    // Pause and resume.
    await player.getByRole("button", { name: "Pause" }).click();
    await expect(player.getByText("Paused")).toBeVisible();
    await player.getByRole("button", { name: "Play" }).click();
    await expect(player.getByRole("button", { name: "Pause" })).toBeVisible();
    // Options: speed applies to what is said next; the panel passes axe.
    await player.getByRole("button", { name: "Read-aloud options" }).click();
    const options = page.getByRole("dialog", { name: "Read-aloud options" });
    await expect(options).toBeVisible();
    await axe(page);
    await options.getByLabel(/Speed/).fill("1.5");
    await options.getByLabel(/Speed/).dispatchEvent("change");
    await expect
      .poll(() => page.evaluate(() => (window as unknown as { __spoken: { rate: number }[] }).__spoken.at(-1)!.rate))
      .toBe(1.5);
    await page.keyboard.press("Escape");
    // Stopping clears the highlight and the player.
    await player.getByRole("button", { name: "Stop reading aloud" }).click();
    await expect(player).toHaveCount(0);
    await expect.poll(() => wordPainted(page)).toBe(false);
  });

  test("a tapped word becomes the new starting point (ENG-36), and a voice without word callbacks highlights sentences", async ({
    page,
    lore,
  }) => {
    await fakeSpeech(page, { words: false });
    const bookId = await lore.sampleBook();
    await signIn(page);
    await openReader(page, bookId);
    await page.getByRole("button", { name: "Listen" }).click();
    const player = page.getByRole("group", { name: "Read aloud" });
    await player.getByRole("button", { name: "Play" }).click();
    await expect(player.getByText(/doesn't say which word/)).toBeVisible({ timeout: 15_000 });
    // Tap a word in the middle of the page: speech starts again there.
    const word = await frame(page)
      .locator("main")
      .evaluate((main) => {
        const win = main.ownerDocument.defaultView!;
        // A word well inside the window, clear of the chrome at the top and bottom.
        for (const p of main.querySelectorAll("p")) {
          for (const node of p.childNodes) {
            if (node.nodeType !== 3) continue;
            for (const m of node.textContent!.matchAll(/\w{4,}/g)) {
              const r = p.ownerDocument.createRange();
              r.setStart(node, m.index + 1);
              r.setEnd(node, m.index + 2);
              const rect = r.getBoundingClientRect();
              const y = rect.y + rect.height / 2;
              if (rect.x > 0 && rect.right < win.innerWidth && y > win.innerHeight * 0.4 && y < win.innerHeight * 0.6) {
                return { text: m[0], x: rect.x + rect.width / 2, y };
              }
            }
          }
        }
        throw new Error("no word in the middle of the page");
      });
    const box = (await page.locator('iframe[title="Book text"]').boundingBox())!;
    await page.mouse.click(box.x + word.x, box.y + word.y);
    await expect
      .poll(() => page.evaluate(() => (window as unknown as { __spoken: { text: string }[] }).__spoken.at(-1)!.text))
      .toMatch(new RegExp(`^${word.text}`));
  });

  test("offers no Listen button when the browser has no voice for the book's language (WEB-39)", async ({
    page,
    lore,
  }) => {
    await fakeSpeech(page, { lang: "fi-FI" });
    const bookId = await lore.sampleBook();
    await signIn(page);
    await openReader(page, bookId);
    await expect(page.getByRole("button", { name: "Contents" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Listen" })).toHaveCount(0);
  });
});

/** The signed-in user's id, as the reader page knows it. */
async function ownerId(page: Page): Promise<string> {
  const r = await page.request.get("/api/v1/me");
  return ((await r.json()) as { id: string }).id;
}
