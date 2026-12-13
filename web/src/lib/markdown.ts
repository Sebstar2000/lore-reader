// SPDX-License-Identifier: AGPL-3.0-only
// The sanitised Markdown subset for model output and user text (WEB-6, WEB-D3, WEB-I5): paragraphs, emphasis,
// strong emphasis, lists and quotations. It parses to a tree that components render as elements, so no
// string is ever inserted as HTML: anything else, raw HTML included, shows as the literal text it is.
// Citation markers arrive as structured stream events, not text (conversation section 6.3); the
// conversation dock renders them beside this tree at M14.

export type Inline = { kind: "text"; text: string } | { kind: "em" | "strong"; children: Inline[] };

export type Block =
  | { kind: "paragraph"; children: Inline[] }
  | { kind: "list"; ordered: boolean; items: Inline[][] }
  | { kind: "quote"; children: Block[] };

const bullet = /^\s{0,3}[-*+]\s+(.*)$/;
const numbered = /^\s{0,3}\d{1,9}[.)]\s+(.*)$/;
const quoted = /^\s{0,3}>\s?(.*)$/;

/** Parse text into blocks. Never throws; unknown syntax stays as text. */
export function parseMarkdown(source: string, depth = 0): Block[] {
  const lines = source.replace(/\r\n?/g, "\n").split("\n");
  const blocks: Block[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i]!;
    if (line.trim() === "") {
      i++;
      continue;
    }
    if (quoted.test(line) && depth < 3) {
      const inner: string[] = [];
      while (i < lines.length && quoted.test(lines[i]!)) inner.push(quoted.exec(lines[i++]!)![1]!);
      blocks.push({ kind: "quote", children: parseMarkdown(inner.join("\n"), depth + 1) });
      continue;
    }
    const listKind = bullet.test(line) ? bullet : numbered.test(line) ? numbered : null;
    if (listKind) {
      const items: Inline[][] = [];
      while (i < lines.length && listKind.test(lines[i]!)) items.push(parseInline(listKind.exec(lines[i++]!)![1]!));
      blocks.push({ kind: "list", ordered: listKind === numbered, items });
      continue;
    }
    // A paragraph takes this line (whatever it is: a quote nested too deep stays text) and the plain lines after.
    const para: string[] = [lines[i++]!.trim()];
    const plain = (l: string): boolean => l.trim() !== "" && !quoted.test(l) && !bullet.test(l) && !numbered.test(l);
    while (i < lines.length && plain(lines[i]!)) para.push(lines[i++]!.trim());
    blocks.push({ kind: "paragraph", children: parseInline(para.join(" ")) });
  }
  return blocks;
}

/** `**strong**`, `__strong__`, `*em*` and `_em_`; unmatched markers stay literal. */
export function parseInline(text: string): Inline[] {
  const out: Inline[] = [];
  let plain = "";
  let i = 0;
  const flush = (): void => {
    if (plain) out.push({ kind: "text", text: plain });
    plain = "";
  };
  while (i < text.length) {
    const two = text.slice(i, i + 2);
    const one = text[i]!;
    const marker = two === "**" || two === "__" ? two : one === "*" || one === "_" ? one : null;
    if (marker) {
      const end = text.indexOf(marker, i + marker.length);
      const inner = end > i + marker.length ? text.slice(i + marker.length, end) : "";
      // Intraword underscores (snake_case) are not emphasis.
      const intraword = marker[0] === "_" && /\w/.test(text[i - 1] ?? "");
      if (inner && !/^\s|\s$/.test(inner) && !intraword) {
        flush();
        out.push({ kind: marker.length === 2 ? "strong" : "em", children: parseInline(inner) });
        i = end + marker.length;
        continue;
      }
    }
    plain += one;
    i++;
  }
  flush();
  return out;
}
