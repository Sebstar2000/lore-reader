// SPDX-License-Identifier: AGPL-3.0-only
// Ingestion test helpers: a small stand-in for the fiction module (the real one arrives at M16), a book
// written for it with invented names, and a fake model that answers extraction steps from the request
// alone: it names only what the given text names, so its output passes validation, unless told to plant
// a later name (the hindsight lint must catch it) or to cite text that is not there.
import type { ChatRequest } from "../ai/adapters/adapter.ts";
import type { FacetModule } from "../ingestion/registry.ts";
import type { Scripted } from "./ai.ts";
import { buildEpub } from "./zip.ts";

const cost = { callsPer100k: 400, inputTokensPer100k: 200_000, outputTokensPer100k: 20_000 };

/** A stand-in `narrative` module: characters, verified events and a running summary. */
export const demoNarrative: FacetModule = {
  id: "narrative",
  version: "0.0.1-test",
  extractionVersion: 1,
  entityKinds: [{ kind: "narrative.character", description: "a named person in the story" }],
  factTypes: [
    {
      type: "narrative.event",
      description: "something that happens, in one sentence",
      verify: true,
      schema: {
        type: "object",
        properties: { summary: { type: "string" } },
        required: ["summary"],
        additionalProperties: false,
      },
    },
  ],
  snapshotKinds: [{ kind: "narrative.summary", description: "the story so far" }],
  registry: { promptVersion: "1", instructions: "Characters only.", cost },
  passes: [
    {
      id: "events",
      kind: "local",
      promptVersion: "1",
      instructions: "List the events.",
      facts: ["narrative.event"],
      cost,
    },
    {
      id: "summary",
      kind: "progressive",
      promptVersion: "1",
      instructions: "Update the summary.",
      snapshots: ["narrative.summary"],
      cost,
    },
  ],
  quotations: { speakerKinds: ["narrative.character"], promptVersion: "1", cost },
  voiceKinds: ["narrative.character"],
};

export const cast = ["Orrin Vell", "Mira Sallow", "Dace Hollin"] as const;

/** Three chapters; Dace Hollin first appears in the second. */
export const demoChapters = [
  {
    id: "c1",
    title: "The Harbour",
    paras: [
      "At first light the captain, Orrin Vell, walked down to the harbour.",
      "The crew trusted Orrin Vell with their lives, and the old boat creaked as he stepped aboard.",
      "On the quay he met Mira Sallow, who carried the map.",
      "“We leave tonight,” said Mira Sallow, folding it away.",
      "Later that morning Mira Sallow and Orrin Vell argued about the course.",
    ],
  },
  {
    id: "c2",
    title: "The Stranger",
    paras: [
      "Before they sailed a stranger, Dace Hollin, asked to come aboard.",
      "Nobody on the boat had heard of Dace Hollin before.",
      "Orrin Vell watched Dace Hollin coil a rope with practised hands.",
      "“I know these waters,” said Dace Hollin quietly.",
    ],
  },
  {
    id: "c3",
    title: "The Storm",
    paras: [
      "The storm came after midnight and the mast groaned.",
      "Mira Sallow found Dace Hollin at the wheel, steering by the stars.",
      "By morning Orrin Vell admitted that the stranger had saved them.",
    ],
  },
];

export function demoEpub(chapters = demoChapters, identifier = "urn:lore-test:demo-voyage"): Buffer {
  return buildEpub({
    title: "The Voyage of the Kestrel",
    identifier,
    metadataExtra: "<dc:subject>Fiction</dc:subject><dc:creator>Test Author</dc:creator>",
    chapters: chapters.map((c) => ({ id: c.id, title: c.title, body: c.paras.map((p) => `<p>${p}</p>`).join("") })),
  });
}

interface Block {
  h: string;
  text: string;
}

function blocksOf(text: string): Block[] {
  const out: Block[] = [];
  for (const line of text.split("\n")) {
    const m = /^\[(b\d+)\](?: \([^)]*\))? (.*)$/.exec(line);
    if (m) out.push({ h: m[1]!, text: m[2]! });
  }
  return out;
}

function registryOf(req: ChatRequest): Map<string, string> {
  const reg = new Map<string, string>();
  for (const p of req.parts)
    if (p.text.startsWith("Known entities:"))
      for (const m of p.text.matchAll(/^(e\d+): (.+?) \(/gm)) reg.set(m[2]!, m[1]!);
  return reg;
}

export interface DemoOptions {
  /** Plant this name in every event summary (a hindsight violation where the text has not met it). */
  plant?: string;
  /** Plant it only on the first answer to a step, so the regenerated answer is clean. */
  plantOnce?: boolean;
  /** Mark every verified fact as unsupported. */
  reject?: boolean;
}

/** A fake model for the demo module's steps. */
export function demoResponder(o: DemoOptions = {}): { respond: (req: ChatRequest) => Scripted; calls: string[] } {
  const calls: string[] = [];
  const respond = (req: ChatRequest): Scripted => {
    const props = ((req.schema as { properties?: object } | undefined)?.properties ?? {}) as Record<string, unknown>;
    const retry = req.parts.some((p) => p.text.startsWith("Your previous answer used"));
    const userText = req.parts
      .filter((p) => p.kind === "user")
      .map((p) => p.text)
      .join("\n");
    const ctxText = req.parts
      .filter((p) => p.kind === "context")
      .map((p) => p.text)
      .join("\n");
    const reply = (kind: string, v: unknown): Scripted => {
      calls.push(kind);
      return { text: JSON.stringify(v) };
    };
    if ("mentions" in props) {
      const seen = new Set<string>();
      const list = [];
      for (const b of blocksOf(userText))
        for (const name of cast)
          if (b.text.includes(name) && !seen.has(name)) {
            seen.add(name);
            list.push({ name, h: b.h, quote: name, present: true, aliasOf: "", sameAs: "" });
          }
      return reply("registry", { mentions: { "narrative.character": list } });
    }
    if ("facts" in props) {
      const reg = registryOf(req);
      const blocks = blocksOf(userText);
      const events = [];
      for (const b of blocks) {
        const names = cast.filter((n) => b.text.includes(n) && reg.has(n));
        if (!names.length) continue;
        const plant = o.plant && !(o.plantOnce && retry) ? ` while ${o.plant} looked on` : "";
        events.push({
          payload: { summary: `${names.join(" and ")} appear${plant}.` },
          entities: names.map((n) => reg.get(n)!),
          citations: [{ h: b.h, quote: names[0]! }],
        });
      }
      const out: Record<string, unknown> = {
        facts:
          "narrative.event" in ((props["facts"] as { properties?: object }).properties ?? {})
            ? { "narrative.event": events }
            : {},
      };
      if ("snapshots" in props) {
        const last = blocks.at(-1);
        const named = cast.filter((n) => reg.has(n));
        out["snapshots"] = last
          ? [
              {
                kind: "narrative.summary",
                subject: "book",
                text: `So far: ${named.join(", ") || "no one"}.`,
                citations: [],
              },
            ]
          : [];
      }
      return reply("pass", out);
    }
    if ("verdicts" in props) {
      const ids = [...userText.matchAll(/^(\S+) \(/gm)].map((m) => m[1]!);
      return reply("verify", { verdicts: ids.map((id) => ({ id, supported: !o.reject })) });
    }
    if ("speakers" in props) {
      void ctxText;
      return reply("speakers", { speakers: [] });
    }
    throw new Error("the demo responder does not know this request");
  };
  return { respond, calls };
}
