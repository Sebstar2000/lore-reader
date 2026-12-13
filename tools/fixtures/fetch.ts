// SPDX-License-Identifier: AGPL-3.0-only
// Maintainer tool: fetch the public-domain fixture books listed in fixtures/manifest.json and write
// each as an exploded EPUB under fixtures/books/<id>/epub/, fully stripped of the source's
// boilerplate, branding, covers and generated pages (C2, QA-9). Never run in CI: it uses the network.
//
//   node tools/fixtures/fetch.ts [<id> ...]
//
// Sources:
//   - "standard-ebooks": the ebook's source repository on GitHub, pinned to a commit.
//   - "gutenberg": the EPUB 3 file from the source's cache, pinned by its SHA-256.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { type FixtureBook, type FixtureManifest, SOURCE_MARKS } from "../checks/hygiene.ts";
import { repoRoot } from "../checks/lib.ts";

const ROLE_CODES: Record<string, string> = {
  author: "aut",
  translator: "trl",
  editor: "edt",
  illustrator: "ill",
  compiler: "com",
};

function run(cmd: string, args: string[], cwd?: string): string {
  return execFileSync(cmd, args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] });
}

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((e) => {
    const p = path.join(dir, e);
    return statSync(p).isDirectory() ? walk(p) : [p];
  });
}

function esc(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

/** Replace the OPF metadata with a minimal record built from the manifest entry. */
function rewriteOpf(opf: string, book: FixtureBook, removedHrefs: Set<string>): string {
  const lang = /<dc:language>([^<]+)<\/dc:language>/.exec(opf)?.[1] ?? "en";
  const creators = book.contributors
    .filter((c) => c.role !== "illustrator")
    .map((c, i) => {
      const tag = c.role === "author" || c.role === "compiler" ? "dc:creator" : "dc:contributor";
      return `\t\t<${tag} id="c${i + 1}">${esc(c.name)}</${tag}>\n\t\t<meta property="role" refines="#c${i + 1}" scheme="marc:relators">${ROLE_CODES[c.role]}</meta>`;
    })
    .join("\n");
  const metadata = [
    `\t\t<dc:identifier id="uid">urn:lore-fixture:${book.id}</dc:identifier>`,
    `\t\t<dc:title>${esc(book.title)}</dc:title>`,
    creators,
    `\t\t<dc:language>${lang}</dc:language>`,
    `\t\t<dc:rights>Public domain worldwide. Markup changes by the Lore Reader project are dedicated to the public domain under CC0 1.0.</dc:rights>`,
    `\t\t<meta property="dcterms:modified">${book.retrieved}T00:00:00Z</meta>`,
  ].join("\n");
  let out = opf.replace(/(<metadata[^>]*>)[\s\S]*?(<\/metadata>)/, `$1\n${metadata}\n\t$2`);
  // Drop the unique-identifier attribute's old target if it differs, and every removed item.
  out = out.replace(/unique-identifier="[^"]*"/, 'unique-identifier="uid"');
  const removedIds = new Set<string>();
  out = out.replace(/[ \t]*<item\b[^>]*\/>\n?/g, (item) => {
    const href = /href="([^"]+)"/.exec(item)?.[1] ?? "";
    if (removedHrefs.has(href)) {
      const id = /id="([^"]+)"/.exec(item)?.[1];
      if (id) removedIds.add(id);
      return "";
    }
    return item.replace(/\s*properties="cover-image"/, "");
  });
  out = out.replace(/[ \t]*<itemref\b[^>]*\/>\n?/g, (ref) =>
    removedIds.has(/idref="([^"]+)"/.exec(ref)?.[1] ?? "") ? "" : ref,
  );
  out = out.replace(/[ \t]*<reference\b[^>]*\/>\n?/g, (ref) =>
    removedHrefs.has((/href="([^"#]+)/.exec(ref)?.[1] ?? "").replace(/^\.\//, "")) ? "" : ref,
  );
  out = out.replace(/[ \t]*<guide>\s*<\/guide>\n?/g, "");
  return out;
}

/** Remove navigation entries that point at removed files or removed anchors. */
function pruneNav(text: string, isRemoved: (href: string) => boolean): string {
  let out = text;
  // EPUB 3 nav: innermost <li> elements whose link is removed (repeat to handle nesting).
  for (let i = 0; i < 3; i++) {
    out = out.replace(
      /[ \t]*<li\b[^>]*>\s*<a\b[^>]*href="([^"]+)"[^>]*>[\s\S]*?<\/a>\s*<\/li>\n?/g,
      (li, href: string) => (isRemoved(href) ? "" : li),
    );
  }
  // EPUB 2 NCX navPoints without children.
  out = out.replace(
    /[ \t]*<navPoint\b[^>]*>\s*<navLabel>[\s\S]*?<\/navLabel>\s*<content src="([^"]+)"\s*\/>\s*<\/navPoint>\n?/g,
    (np, src: string) => (isRemoved(src) ? "" : np),
  );
  return out;
}

function fromStandardEbooks(book: FixtureBook, work: string): { epubDir: string; removed: string[] } {
  const repo = path.join(work, "repo");
  run("git", ["clone", "--quiet", `https://github.com/standardebooks/${book.sourceId}`, repo]);
  run("git", ["checkout", "--quiet", book.sourceRevision], repo);
  const src = path.join(repo, "src");
  const removedFiles = [
    "text/imprint.xhtml",
    "text/colophon.xhtml",
    "text/uncopyright.xhtml",
    "text/titlepage.xhtml",
    "images/cover.svg",
    "images/logo.svg",
    "images/titlepage.svg",
  ];
  const epubRoot = path.join(src, "epub");
  // Text only: drop every image (later illustrators may not be public domain worldwide).
  for (const f of walk(path.join(epubRoot, "images"))) {
    const rel = path.relative(epubRoot, f).split(path.sep).join("/");
    if (!removedFiles.includes(rel)) removedFiles.push(rel);
  }
  for (const rel of removedFiles) rmSync(path.join(epubRoot, rel), { force: true });
  rmSync(path.join(epubRoot, "images"), { recursive: true, force: true });
  const removed = new Set(removedFiles);
  const opfPath = path.join(epubRoot, "content.opf");
  writeFileSync(opfPath, rewriteOpf(readFileSync(opfPath, "utf8"), book, removed));
  let editorial = 0;
  for (const f of walk(epubRoot).filter((x) => x.endsWith(".xhtml"))) {
    let t = readFileSync(f, "utf8");
    const dir = path.dirname(path.relative(epubRoot, f));
    t = pruneNav(t, (href) => removed.has(path.posix.normalize(path.posix.join(dir, href.split("#")[0]!))));
    t = t.replace(/[ \t]*<figure\b[\s\S]*?<\/figure>\n?/g, "").replace(/[ \t]*<img\b[^>]*\/>\n?/g, "");
    // Bracketed notes added by the source's own editors, signed with the source's name.
    t = t.replace(/ ?\[[^\]]*<cite>[^<]*Standard Ebooks<\/cite>\]/g, () => {
      editorial++;
      return "";
    });
    writeFileSync(f, t);
  }
  const extra = editorial ? [`${editorial} bracketed note(s) added by the source's editors`] : [];
  return {
    epubDir: src,
    removed: [
      ...removed,
      "publisher metadata, producer credits and source links in content.opf",
      "figures and images",
      ...extra,
    ],
  };
}

function fromGutenberg(book: FixtureBook, work: string): { epubDir: string; removed: string[] } {
  const file = path.join(work, "book.epub");
  run("curl", [
    "-sSfL",
    "-o",
    file,
    `https://www.gutenberg.org/cache/epub/${book.sourceId}/pg${book.sourceId}-images-3.epub`,
  ]);
  const sha = createHash("sha256").update(readFileSync(file)).digest("hex");
  if (sha !== book.sourceRevision)
    throw new Error(`${book.id}: source file changed (sha256 ${sha}); review it and update sourceRevision`);
  const dir = path.join(work, "x");
  run("unzip", ["-q", file, "-d", dir]);
  const removed: string[] = [];
  const all = walk(dir);
  const opfPath = all.find((f) => f.endsWith(".opf"))!;
  const opfDir = path.dirname(opfPath);
  const removedHrefs = new Set<string>();
  for (const f of all) {
    const rel = path.relative(opfDir, f).split(path.sep).join("/");
    if (/wrap0000\.xhtml$|cover\.(jpg|png)$/.test(rel) || /^images\//.test(rel) || /\.(jpg|jpeg|png|gif)$/i.test(rel)) {
      rmSync(f);
      removedHrefs.add(rel);
    }
  }
  if (removedHrefs.size) removed.push("generated cover and wrapper page, and all images");
  // Pass 1: strip boilerplate from content files; a file left with no text was boilerplate only.
  for (const f of walk(dir).filter((x) => /\.(xhtml|html)$/.test(x))) {
    let t = readFileSync(f, "utf8");
    t = t.replace(/<header\b[^>]*id="pg-header"[\s\S]*?<\/header>/, "");
    t = t.replace(
      /<section\b[^>]*id="pg-footer"[\s\S]*<\/section>\s*(?=<\/body>)|<footer\b[^>]*id="pg-footer"[\s\S]*<\/footer>/,
      "",
    );
    t = t.replace(/[ \t]*<meta name="generator"[^>]*\/>\n?/g, "");
    t = t.replace(/<title>[^<]*gutenberg[^<]*<\/title>/i, `<title>${esc(book.title)}</title>`);
    t = t.replace(/[ \t]*<p\b[^>]*>\s*Produced by[\s\S]*?<\/p>\n?/g, "");
    t = t.replace(/[ \t]*<div\b[^>]*>\s*Produced by[\s\S]*?<\/div>\n?/g, "");
    t = t.replace(/[ \t]*<figure\b[\s\S]*?<\/figure>\n?/g, "").replace(/[ \t]*<img\b[^>]*\/>\n?/g, "");
    const body = /<body\b[^>]*>([\s\S]*)<\/body>/.exec(t)?.[1] ?? "";
    const isNav = /epub:type="toc"|<nav\b/.test(t);
    if (!isNav && body.replace(/<[^>]+>/g, "").trim() === "") {
      rmSync(f);
      removedHrefs.add(path.relative(opfDir, f).split(path.sep).join("/"));
      continue;
    }
    writeFileSync(f, t);
  }
  writeFileSync(opfPath, rewriteOpf(readFileSync(opfPath, "utf8"), book, removedHrefs));
  // Pass 2: navigation and identifiers.
  for (const f of walk(dir).filter((x) => /\.(xhtml|html|ncx)$/.test(x))) {
    let t = readFileSync(f, "utf8");
    t = t.replace(/[ \t]*<meta name="dtb:generator"[^>]*\/>\n?/g, "");
    t = t.replace(/(<meta name="dtb:uid" content=")[^"]*(")/, `$1urn:lore-fixture:${book.id}$2`);
    t = pruneNav(t, (href) => /#pg-(header|footer)|wrap0000/.test(href) || removedHrefs.has(href.split("#")[0]!));
    writeFileSync(f, t);
  }
  for (const f of walk(dir).filter((x) => x.endsWith(".css"))) {
    // Style rules for the removed licence footer.
    writeFileSync(f, readFileSync(f, "utf8").replace(/[^{}]*gutenberg[^{}]*\{[^}]*\}\n?/gi, ""));
  }
  removed.push(
    "source header and licence footer",
    "producer credits",
    "generator metadata",
    "source identifiers in content.opf and toc.ncx",
  );
  return { epubDir: dir, removed };
}

function main(): void {
  const manifestPath = path.join(repoRoot, "fixtures/manifest.json");
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as FixtureManifest;
  const wanted = new Set(process.argv.slice(2));
  for (const book of manifest.books) {
    if (wanted.size && !wanted.has(book.id)) continue;
    const work = mkdtempSync(path.join(tmpdir(), `lore-fixture-${book.id}-`));
    const result = book.source === "Standard Ebooks" ? fromStandardEbooks(book, work) : fromGutenberg(book, work);
    const out = path.join(repoRoot, "fixtures/books", book.id, "epub");
    rmSync(out, { recursive: true, force: true });
    cpSync(result.epubDir, out, { recursive: true });
    for (const f of walk(out)) {
      const t = readFileSync(f, "utf8");
      const text = t.replace(/https:\/\/standardebooks\.org\/vocab\/1\.0/g, "");
      if (SOURCE_MARKS.some((re) => re.test(text)))
        throw new Error(`${book.id}: ${path.relative(repoRoot, f)} still names its source`);
    }
    book.removed = result.removed;
    rmSync(work, { recursive: true, force: true });
    console.log(`${book.id}: ${walk(out).length} files`);
  }
  if (existsSync(manifestPath)) writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
}

main();
