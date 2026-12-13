// SPDX-License-Identifier: AGPL-3.0-only
// XML and XHTML parsing for EPUB (LIB-6). htmlparser2 never reads a DTD, never expands entities declared
// in a document and never fetches anything, so external entities and entity expansion attacks have
// nothing to work with: an undeclared entity stays literal text.
import { type ChildNode, type Document, type Element, isTag, isText } from "domhandler";
import { parseDocument } from "htmlparser2";

export type { Document, Element, ChildNode };
export { isTag, isText };

/** OPF, NCX and container files: XML, names as written. */
export function parseXml(text: string): Document {
  return parseDocument(text, { xmlMode: true, decodeEntities: true });
}

/** Content documents: tolerant HTML parsing that honours self-closing tags, attribute names as written. */
export function parseXhtml(text: string): Document {
  return parseDocument(text, {
    xmlMode: false,
    decodeEntities: true,
    recognizeSelfClosing: true,
    lowerCaseTags: true,
    lowerCaseAttributeNames: false,
    recognizeCDATA: true,
  });
}

/** The name without its namespace prefix, lower-cased. */
export function localName(el: Element): string {
  const i = el.name.lastIndexOf(":");
  return (i >= 0 ? el.name.slice(i + 1) : el.name).toLowerCase();
}

/** An attribute by local name (`type` finds `epub:type`), or by exact name if it has a prefix. */
export function attr(el: Element, name: string): string | undefined {
  if (el.attribs[name] !== undefined) return el.attribs[name];
  if (name.includes(":")) return undefined;
  for (const [k, v] of Object.entries(el.attribs)) {
    const i = k.lastIndexOf(":");
    if (i >= 0 && k.slice(i + 1).toLowerCase() === name) return v;
  }
  return undefined;
}

export function childElements(node: Document | Element): Element[] {
  return node.children.filter(isTag);
}

/** Every descendant element with the local name, in document order. */
export function findAll(node: Document | Element, name: string): Element[] {
  const out: Element[] = [];
  const walk = (n: Document | Element): void => {
    for (const c of n.children) {
      if (!isTag(c)) continue;
      if (localName(c) === name) out.push(c);
      walk(c);
    }
  };
  walk(node);
  return out;
}

export function findFirst(node: Document | Element, name: string): Element | undefined {
  return findAll(node, name)[0];
}

export function textContent(node: ChildNode | Document): string {
  if (isText(node)) return node.data;
  if ("children" in node) return node.children.map((c) => textContent(c)).join("");
  return "";
}

/** epub:type tokens (and ARIA doc- roles, which say the same), lower-cased, prefixes removed. */
export function semanticTypes(el: Element): string[] {
  const out: string[] = [];
  for (const t of (attr(el, "type") ?? "").split(/\s+/)) {
    if (!t) continue;
    const i = t.lastIndexOf(":");
    out.push((i >= 0 ? t.slice(i + 1) : t).toLowerCase());
  }
  for (const r of (el.attribs["role"] ?? "").split(/\s+/)) if (r.startsWith("doc-")) out.push(r.slice(4).toLowerCase());
  return out;
}

/** Resolve an href against the directory of `base` inside the archive. Returns undefined if it escapes. */
export function resolveHref(base: string, href: string): { path: string; fragment?: string } | undefined {
  const [rawPath = "", ...frag] = href.split("#");
  const fragment = frag.length ? decodeURIComponentSafe(frag.join("#")) : undefined;
  let p: string;
  if (rawPath === "") p = base;
  else {
    if (/^[a-z][a-z0-9+.-]*:/i.test(rawPath) || rawPath.startsWith("/")) return undefined;
    const dir = base.includes("/") ? base.slice(0, base.lastIndexOf("/") + 1) : "";
    const parts: string[] = [];
    for (const seg of (dir + decodeURIComponentSafe(rawPath.split("?")[0]!)).split("/")) {
      if (seg === "" || seg === ".") continue;
      if (seg === "..") {
        if (parts.length === 0) return undefined;
        parts.pop();
      } else parts.push(seg);
    }
    p = parts.join("/");
  }
  return fragment === undefined ? { path: p } : { path: p, fragment };
}

function decodeURIComponentSafe(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}
