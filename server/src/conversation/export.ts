// SPDX-License-Identifier: AGPL-3.0-only
// Conversation export (conversation §7): Markdown (a readable transcript with voice names, the
// simulation label, the boundary per turn, labels and citations as quoted text with deep links) and JSON
// (every stored field). Collapsed turns are included and marked; trace contents are never exported.
import type { Conversation, Turn } from "./store.ts";

/** How the stances that need naming read in a transcript (PHIL-8); plain conversation has no label. */
const stanceNames: Record<string, string> = {
  steelman: "Steelman",
  sparring: "Challenge",
  socratic: "Socratic",
  tutor: "Tutor",
};

export interface ExportTurn {
  turn: Turn;
  collapsed: boolean;
  /** Deep links per citation handle (reader route with a range), when the range still resolves. */
  links: Record<number, string>;
  /** The unit each citation is in, by handle, when the book has units. */
  units?: Record<number, { label: string | null; title: string | null }>;
}

export interface ExportInput {
  conversation: Conversation;
  voiceNames: Record<string, string>;
  turns: ExportTurn[];
  simulationLabel: string;
  exportedAt: string;
}

/** The JSON export's format version (D25); its schema is api/export/lore.conversation-1.schema.json. */
export const CONVERSATION_EXPORT_VERSION = "1.2.0";

export function exportJson(x: ExportInput): unknown {
  return {
    format: "lore.conversation",
    formatVersion: CONVERSATION_EXPORT_VERSION,
    exportedAt: x.exportedAt,
    conversation: x.conversation,
    // What a reply rested on is the server's own record, of no use away from it.
    turns: x.turns.map(({ turn, collapsed }) => ({ ...turn, evidence: undefined, collapsed })),
  };
}

/**
 * Titles, names and text all come from books, readers and models, so the whole file is made inert: no viewer
 * loads a picture or runs HTML from it. Every picture starts with `![` and every tag with `<` and one of
 * these characters, and Lore writes neither itself. The `<` becomes an entity, because a backslash already
 * in the text would undo one put in front of it.
 */
const inert = (s: string): string => s.replace(/!\[/g, "!\\[").replace(/<(?=[a-z!/?])/gi, "&lt;");

const quote = (s: string): string =>
  s
    .split(/\r?\n/)
    .map((l) => `> ${l}`)
    .join("\n");

export function exportMarkdown(x: ExportInput): string {
  const c = x.conversation;
  const out: string[] = [`# ${c.title || (c.purpose === "explain" ? "Explanations" : "Conversation")}`, ""];
  const voices = c.participants.map((p) => x.voiceNames[p.id] ?? p.voiceId).join(", ");
  out.push(`Voices: ${voices} (${x.simulationLabel})`, `Started: ${c.createdAt}`, "");
  for (const { turn: t, collapsed, links, units } of x.turns) {
    const who =
      t.author === "reader"
        ? "You"
        : t.author === "lore"
          ? "Lore"
          : `${x.voiceNames[t.participantId ?? ""] ?? "Voice"} (${x.simulationLabel})`;
    const where = Object.values(t.boundaryLabels).join("; ");
    out.push(`## ${who}`, "");
    const meta = [
      where && `Boundary: ${where}`,
      `Mode: ${t.boundaryMode}`,
      t.author === "voice" && t.stance && stanceNames[t.stance] && `Stance: ${stanceNames[t.stance]}`,
      t.status !== "complete" && `Status: ${t.status}`,
    ];
    if (collapsed) meta.push("From later in the book than where you are now");
    if (t.author === "voice" && !t.selected) meta.push(`Variant ${t.variantIndex + 1}, not selected`);
    out.push(`_${meta.filter(Boolean).join(" · ")}_`, "");
    if (t.selection) out.push(quote(t.selection.exact), "");
    if (t.text) out.push(t.text, "");
    for (const l of t.labels) {
      const span = t.text.slice(l.from, l.to);
      if (l.kind === "paraphrase") out.push(`- Paraphrase (not an exact quotation): ${span}`);
      if (l.kind === "outside-knowledge") out.push(`- Outside the book${l.date ? ` (as of ${l.date})` : ""}: ${span}`);
    }
    for (const ct of t.citations) {
      const link = links[ct.handle];
      const tags = ct.labels.length ? ` (${ct.labels.join(", ")})` : "";
      const u = units?.[ct.handle];
      const place = u?.title || u?.label ? ` ${u.title ?? u.label ?? ""}` : "";
      out.push(
        `[${ct.handle}]${place}${tags}${ct.orphaned ? " (passage no longer found)" : ""}${link ? ` ${link}` : ""}`,
        "",
      );
      if (ct.text) out.push(quote(ct.text), "");
    }
  }
  return inert(
    out
      .join("\n")
      .replace(/\n{3,}/g, "\n\n")
      .trimEnd() + "\n",
  );
}
