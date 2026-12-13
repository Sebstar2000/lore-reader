// SPDX-License-Identifier: AGPL-3.0-only
// The import security corpus (LIB-5, LIB-6, LIB-11; acceptance 5): every hostile file is refused,
// sanitised or stopped as specified, and none leaves a partial book behind. (A conversion that hangs is
// stopped at the timeout: see import.test.ts.)
import { readdirSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { App } from "../app.ts";
import { cookieFor, startTestApp, testEnv, type TestEnv } from "../testing/harness.ts";
import { api, type Client, importBook, upload } from "../testing/library.ts";
import { buildEpub, zip } from "../testing/zip.ts";

let t: TestEnv;
let app: App;
let c: Client;

beforeAll(async () => {
  t = testEnv({ LORE_LIBRARY__MAX_UPLOAD_BYTES: "2000000" });
  app = await startTestApp(t);
  const adminId = (app.instance.db.prepare(`SELECT id FROM users WHERE username = 'admin'`).get() as { id: string }).id;
  c = { app, headers: cookieFor(app, adminId) };
});
afterAll(async () => {
  await app.stop("test");
  t.cleanup();
});

const chapter = { id: "c1", title: "One", body: "<p>Plain text.</p>" };

function noPartialBook(): void {
  expect((app.instance.db.prepare(`SELECT COUNT(*) AS n FROM books`).get() as { n: number }).n).toBe(0);
  expect(readdirSync(app.imports.stagingRoot)).toEqual([]);
}

describe("import security corpus (LIB-6)", { tags: ["integration"] }, () => {
  it("refuses an archive bomb before unpacking it", async () => {
    const r = await upload(
      c,
      buildEpub({ chapters: [chapter], extra: [{ name: "OEBPS/zeros.bin", data: Buffer.alloc(50_000_000) }] }),
      "bomb.epub",
    );
    expect(r.status).toBe(422);
    expect(r.json.code).toBe("import.archive-limits");
    noPartialBook();
  });

  it("stops an entry that inflates past its declared size", async () => {
    const r = await upload(c, buildEpub({ chapters: [{ ...chapter }], extra: [] }).subarray(0, 0), "empty.epub");
    expect(r.status).toBe(400);
    const lying = zip([
      { name: "mimetype", data: "application/epub+zip", store: true },
      {
        name: "META-INF/container.xml",
        data: `<?xml version="1.0"?><container xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>`,
        declaredSize: 20,
      },
    ]);
    const r2 = await upload(c, lying, "lying.epub");
    expect(r2.json.status).toBe("failed");
    expect(r2.json.error.code).toBe("archive-limits");
    noPartialBook();
  });

  it("refuses path traversal and links in the archive", async () => {
    for (const extra of [
      { name: "../evil.xhtml", data: "x" },
      { name: "OEBPS/link", data: "/etc/passwd", mode: 0o120777 },
    ]) {
      const r = await upload(c, buildEpub({ chapters: [chapter], extra: [extra] }), "evil.epub");
      expect(r.status).toBe(422);
      expect(r.json.code).toBe("import.invalid-file");
    }
    noPartialBook();
  });

  it("refuses DRM, but accepts font obfuscation alone (LIB-5)", async () => {
    const enc = (alg: string): string =>
      `<encryption xmlns="urn:oasis:names:tc:opendocument:xmlns:container" xmlns:enc="http://www.w3.org/2001/04/xmlenc#"><enc:EncryptedData><enc:EncryptionMethod Algorithm="${alg}"/><enc:CipherData><enc:CipherReference URI="OEBPS/c1.xhtml"/></enc:CipherData></enc:EncryptedData></encryption>`;
    const drm = await upload(
      c,
      buildEpub({
        chapters: [chapter],
        extra: [{ name: "META-INF/encryption.xml", data: enc("http://www.w3.org/2001/04/xmlenc#aes128-cbc") }],
      }),
      "drm.epub",
    );
    expect(drm.status).toBe(422);
    expect(drm.json.code).toBe("import.drm-protected");
    const adept = await upload(
      c,
      buildEpub({ chapters: [chapter], extra: [{ name: "META-INF/rights.xml", data: "<rights/>" }] }),
      "adept.epub",
    );
    expect(adept.json.code).toBe("import.drm-protected");
    const flagged = await upload(
      c,
      zip([{ name: "mimetype", data: "application/epub+zip", store: true, encrypted: true }]),
      "zipcrypto.epub",
    );
    expect(flagged.json.code).toBe("import.drm-protected");
    noPartialBook();
    const fonts = await upload(
      c,
      buildEpub({
        chapters: [chapter],
        extra: [{ name: "META-INF/encryption.xml", data: enc("http://www.idpf.org/2008/embedding") }],
      }),
      "fonts.epub",
    );
    expect(fonts.json.status).toBe("awaiting-confirmation");
    await api(c, "POST", `/api/v1/imports/${fonts.json.id}/cancel`);
  });

  it("never expands external or recursive entities (XXE, entity expansion)", async () => {
    const doctype = `<!DOCTYPE html [<!ENTITY xxe SYSTEM "file:///etc/passwd"><!ENTITY lol "lol"><!ENTITY lol2 "&lol;&lol;&lol;&lol;&lol;&lol;&lol;&lol;"><!ENTITY lol3 "&lol2;&lol2;&lol2;&lol2;&lol2;&lol2;&lol2;">]>`;
    const rec = await importBook(c, withDoctype(doctype), "xxe.epub");
    const m = (await api(c, "GET", `/api/v1/books/${rec.result!.bookId}/text`)).json;
    const s = (await api(c, "GET", `/api/v1/books/${rec.result!.bookId}/text/sections/${m.sections[0].id}`)).json;
    const text = s.blocks.map((b: { text: string }) => b.text).join("\n");
    expect(text).toContain("Before &xxe; &lol3; after.");
    expect(text).not.toMatch(/root:|lollol/);
  });

  it("drops scripts, event handlers, frames and forms, and serves assets that cannot run", async () => {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="2" height="2"><rect width="2" height="2" fill="#000"/></svg>`;
    const body = `<script>alert(1)</script><p onclick="steal()">Kept <a href="javascript:alert(1)">text</a>.</p><iframe src="https://example.org"></iframe><form><input value="x"/></form><img src="ok.svg" alt="A dot"/>`;
    const rec = await importBook(
      c,
      buildEpub({
        identifier: "urn:lore-test:script",
        chapters: [{ id: "c1", title: "One", body }],
        extra: [{ name: "OEBPS/ok.svg", data: svg }],
      }),
      "script.epub",
    );
    const bookId = rec.result!.bookId;
    const m = (await api(c, "GET", `/api/v1/books/${bookId}/text`)).json;
    const s = (await api(c, "GET", `/api/v1/books/${bookId}/text/sections/${m.sections[0].id}`)).json;
    expect(s.blocks.map((b: { type: string; text: string }) => `${b.type}:${b.text}`)).toEqual([
      "paragraph:Kept text.",
      "figure:",
    ]);
    expect(JSON.stringify(s)).not.toMatch(/alert|steal|javascript|example\.org/);
    const res = await fetch(`http://127.0.0.1:${app.port()}/api/v1/books/${bookId}/assets/${m.assets[0].id}`, {
      headers: c.headers,
    });
    expect(res.headers.get("content-type")).toBe("image/svg+xml");
    expect(res.headers.get("content-security-policy")).toContain("sandbox");
    expect(await res.text()).toContain("<rect");
  });

  it("refuses files over the upload limit, and formats it cannot read", async () => {
    const big = await upload(c, Buffer.alloc(2_000_001, 0x61), "big.txt");
    expect(big.status).toBe(413);
    const pdf = await upload(c, Buffer.from("%PDF-1.7\n..."), "doc.pdf");
    expect(pdf.status).toBe(415);
    expect(pdf.json.code).toBe("import.unsupported-format");
    const binary = await upload(c, Buffer.from([0, 1, 2, 3, 0, 0, 7]), "x.bin");
    expect(binary.status).toBe(415);
    const notEpub = await upload(c, zip([{ name: "word/document.xml", data: "<w/>" }]), "x.docx");
    expect(notEpub.status).toBe(415);
    expect(readdirSync(app.imports.stagingRoot)).toEqual([]);
  });
});

/** An EPUB whose package and chapter declare entities in a DOCTYPE. */
function withDoctype(doctype: string): Buffer {
  const body = `<p>Before &xxe; &lol3; after.</p>`;
  const doc = `<?xml version="1.0" encoding="utf-8"?>\n${doctype}\n<html xmlns="http://www.w3.org/1999/xhtml"><head><title>One</title></head><body>${body}</body></html>`;
  return zip([
    { name: "mimetype", data: "application/epub+zip", store: true },
    {
      name: "META-INF/container.xml",
      data: `<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>`,
    },
    {
      name: "content.opf",
      data: `<?xml version="1.0"?>${doctype}<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="u"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="u">urn:lore-test:xxe</dc:identifier><dc:title>&xxe;</dc:title></metadata><manifest><item id="c1" href="c1.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="c1"/></spine></package>`,
    },
    { name: "c1.xhtml", data: doc },
  ]);
}
