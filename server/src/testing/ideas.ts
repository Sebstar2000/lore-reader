// SPDX-License-Identifier: AGPL-3.0-only
// Test helpers for the `ideas` facet: a small invented book of essays with a translator's introduction,
// and a fake model that answers each ideas step from the request alone, so its output passes validation
// unless told otherwise. Every name and sentence here is invented.
import type { ChatRequest } from "../ai/adapters/adapter.ts";
import type { Scripted } from "./ai.ts";
import { scriptedVerdicts } from "./verify.ts";
import { buildEpub } from "./zip.ts";

export const thinkers = ["Ostrel", "Corvane"] as const;
export const concepts = ["prohairesis", "assent"] as const;

/** Four short essays; Ostrel is reported in the second, Corvane only in the introduction and the fourth. */
export const essays = [
  {
    id: "e1",
    title: "Of the Morning",
    paras: [
      "We are disturbed not by events but by our judgements about them.",
      "Therefore the work of the morning is to examine each judgement before giving assent.",
      "A gardener who curses the frost changes nothing but his own temper.",
    ],
  },
  {
    id: "e2",
    title: "Of Pain",
    paras: [
      "Ostrel says that pain is the greatest evil, and that the wise flee it.",
      "But pain passes, and what passes cannot be the greatest evil.",
      "So prohairesis is possible even in pain, for the mind need not follow the body.",
    ],
  },
  {
    id: "e3",
    title: "Of Company",
    paras: [
      "Choose companions who make you better, for habits pass between friends.",
      "Is solitude better than company? Only when company corrupts.",
      "Therefore prohairesis is kept among others by choosing them well.",
    ],
  },
  {
    id: "e4",
    title: "Of Endings",
    paras: [
      "Corvane taught that every ending is a return to the whole.",
      "If every ending is a return, then no ending is a loss.",
      "Hence the last essay ends where the first began: with judgement and assent.",
    ],
  },
];

/** A translator's introduction (front matter, not counting text) that names a thinker and a view. */
export const introduction = [
  "The translator notes that Corvane is the hidden teacher of these essays.",
  "In the translator's opinion the author therefore holds that pleasure is the only good.",
];

const author = "<dc:creator>Test Author</dc:creator>";

/** A page that argues nothing: a title page or a publisher's note the book does not mark as such. */
export const plainPage = "Printed for the Garden Press by its own hands, and sold at the gate.";

/** A long page that argues nothing: the list of a publisher's other books, one short line for each. */
export const catalogue = [
  plainPage,
  ...Array.from({ length: 120 }, (_, i) => `Gardener ${i + 1}: Plain Notes on Beds. Cloth, ${i + 2} pence.`),
];

/**
 * `plain`: put a page that starts with `plainPage` before the essay at this index, or after the last one.
 * `times`: say each essay over, so it is long enough to be main text beside a long page.
 */
export function essaysEpub(
  identifier = "urn:lore-test:garden-essays",
  metadata = author,
  plain?: { before: number; paras?: readonly string[]; times?: number },
): Buffer {
  const page = {
    id: "plain",
    title: "The Press",
    body: (plain?.paras ?? [plainPage]).map((p) => `<p>${p}</p>`).join(""),
  };
  return buildEpub({
    title: "The Garden Essays",
    identifier,
    metadataExtra: `<dc:subject>Philosophy</dc:subject><dc:subject>Essays</dc:subject>${metadata}`,
    chapters: [
      {
        id: "intro",
        title: "Introduction",
        body: introduction.map((p) => `<p>${p}</p>`).join(""),
        bodyType: "frontmatter introduction",
      },
      ...essays.flatMap((e, i) => [
        ...(i === plain?.before ? [page] : []),
        {
          id: e.id,
          title: e.title,
          body: e.paras
            .map((p) => `<p>${p}</p>`)
            .join("")
            .repeat(plain?.times ?? 1),
        },
      ]),
      ...(plain && plain.before >= essays.length ? [page] : []),
    ],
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

function knownFacts(req: ChatRequest): { h: string; type: string; payload: Record<string, unknown> }[] {
  const out = [];
  for (const p of req.parts)
    if (p.text.startsWith("Known facts:"))
      for (const m of p.text.matchAll(/^(f\d+): (\S+): (.*)$/gm))
        out.push({ h: m[1]!, type: m[2]!, payload: JSON.parse(m[3]!) as Record<string, unknown> });
  return out;
}

const firstWords = (t: string, n = 5): string => t.split(" ").slice(0, n).join(" ");

export interface IdeasOptions {
  /** Attribute every thinker's view to the author (PHIL-4: the facet must reject it). */
  misattribute?: boolean;
  /** Cite each claim by its quote's first two words only. */
  citeOpening?: boolean;
  /** Quote an implicit premise (PHIL-5: the facet must reject it). */
  quoteImplicit?: boolean;
  /** Plant this name in every snapshot (the hindsight lint must catch it where not yet introduced). */
  plant?: string;
  /** Snapshot steps answer with no snapshot at all (the run must fail, not reach full with gaps). */
  noSnapshots?: boolean;
  /** Every pass answers with nothing at all, as if the book argued nothing. */
  silent?: boolean;
  /**
   * The verifier quotes the block after each citation as evidence too (D28): stamps must move there,
   * and a fact whose evidence lies in the next unit must be dropped.
   */
  laterEvidence?: boolean;
}

/** A fake model for the ideas steps. `calls` records each step kind answered. */
export function ideasResponder(o: IdeasOptions = {}): { respond: (req: ChatRequest) => Scripted; calls: string[] } {
  const calls: string[] = [];
  const respond = (req: ChatRequest): Scripted => {
    const props = ((req.schema as { properties?: object } | undefined)?.properties ?? {}) as Record<string, unknown>;
    const userText = req.parts
      .filter((p) => p.kind === "user")
      .map((p) => p.text)
      .join("\n");
    const reply = (kind: string, v: unknown): Scripted => {
      calls.push(kind);
      return { text: JSON.stringify(v) };
    };
    const blocks = blocksOf(userText);
    if ("mentions" in props) {
      const seen = new Set<string>();
      const out: Record<string, unknown[]> = { "ideas.concept": [], "ideas.thinker": [] };
      for (const b of blocks)
        for (const [kind, names] of [
          ["ideas.thinker", thinkers],
          ["ideas.concept", concepts],
        ] as const)
          for (const name of names)
            if (b.text.includes(name) && !seen.has(name)) {
              seen.add(name);
              out[kind]!.push({ name, h: b.h, quote: name, present: true, aliasOf: "", sameAs: "" });
            }
      return reply("registry", { mentions: out });
    }
    if ("verdicts" in props) {
      // A judge that checks attribution: a view given to the author is not supported when the cited text
      // reports it as a named thinker's ("Ostrel says ...").
      return reply(
        "verify",
        scriptedVerdicts(
          req,
          (c) => {
            const holder = (JSON.parse(c.statement) as { holder?: string }).holder;
            const cited = c.cited.join(" / ");
            const reported = thinkers.some((t) => new RegExp(`${t} (says|taught|teaches|holds)`).test(cited));
            return !(holder === "author" && reported);
          },
          (c) => {
            const own = c.inWindow.map((x) => ({ h: x.h, quote: x.text.slice(0, 40) }));
            if (!o.laterEvidence) return own;
            const passage = blocksOf(
              req.parts
                .filter((p) => p.kind === "context")
                .map((p) => p.text)
                .join("\n"),
            );
            const last = c.inWindow.at(-1);
            const next = last ? passage[passage.findIndex((b) => b.h === last.h) + 1] : undefined;
            return next ? [...own, { h: next.h, quote: firstWords(next.text) }] : own;
          },
        ),
      );
    }
    if ("facts" in props) {
      // As a real model does with a page that argues nothing.
      if (o.silent || blocks.some((b) => b.text.startsWith(plainPage)))
        return reply("nothing", { facts: {}, snapshots: [] });
      const types = Object.keys(((props["facts"] as { properties?: object }).properties ?? {}) as object);
      const reg = registryOf(req);
      const known = knownFacts(req);
      const facts: Record<string, unknown[]> = {};
      if (types.includes("ideas.claim")) {
        facts["ideas.claim"] = blocks.map((b, i) => {
          const who = thinkers.find((t) => b.text.includes(t) && reg.has(t));
          const reported = !!who && !o.misattribute;
          return {
            key: `c${i + 1}`,
            payload: {
              statement: b.text,
              holder: reported ? "thinker" : "author",
              mode: reported ? "reports" : "asserts",
              kind: "principle",
              quote: firstWords(b.text),
            },
            entities: who ? [reg.get(who)!] : [],
            citations: [{ h: b.h, quote: o.citeOpening ? firstWords(b.text, 2) : b.text }],
          };
        });
        facts["ideas.definition"] = [];
        facts["ideas.objection"] = [];
        facts["ideas.reply"] = [];
        facts["ideas.evidence"] = [];
      }
      if (types.includes("ideas.argument")) {
        // Over the claims of this same answer, the first premise naming its claim by key.
        const claims = ((facts["ideas.claim"] ?? []) as { key: string; payload: Record<string, unknown> }[])
          .filter((c) => c.payload["holder"] === "author")
          .map((c) => ({ h: c.key, payload: c.payload }));
        const at = (q: string): Block | undefined => blocks.find((b) => b.text.includes(q));
        facts["ideas.argument"] =
          claims.length >= 2
            ? [
                {
                  key: "a1",
                  payload: {
                    conclusion: String(claims.at(-1)!.payload["statement"]),
                    holder: "author",
                    premises: [
                      {
                        statement: String(claims[0]!.payload["statement"]),
                        implicit: false,
                        claimId: claims[0]!.h,
                        quote: String(claims[0]!.payload["quote"]),
                      },
                      {
                        statement: "What the mind can choose is in our power.",
                        implicit: true,
                        claimId: "",
                        quote: o.quoteImplicit ? String(claims[0]!.payload["quote"]) : "",
                      },
                    ],
                    form: "",
                  },
                  entities: [],
                  citations: [claims[0]!, claims.at(-1)!]
                    .map((c) => ({ q: String(c.payload["quote"]), b: at(String(c.payload["quote"])) }))
                    .filter((x) => x.b)
                    .map((x) => ({ h: x.b!.h, quote: x.q })),
                },
              ]
            : [];
      }
      if (types.includes("ideas.position")) {
        const earlier = known.filter((f) => f.type === "ideas.position").at(-1);
        const b = blocks[0]!;
        facts["ideas.position"] = [
          {
            key: "p1",
            payload: {
              question: "What disturbs us?",
              holder: "author",
              statement: b.text,
              develops: earlier ? "refines" : "new",
              previous: earlier?.h ?? "",
            },
            entities: [],
            citations: [{ h: b.h, quote: firstWords(b.text) }],
          },
        ];
      }
      const out: Record<string, unknown> = { facts };
      if ("snapshots" in props && !o.noSnapshots) {
        const last = blocks.at(-1)!;
        out["snapshots"] = [
          {
            kind: "ideas.argument-state",
            subject: "book",
            text: `Where it stands: ${firstWords(last.text, 6)}.${o.plant ? ` As ${o.plant} taught.` : ""} Known facts: ${known.length}.`,
            citations: [{ h: last.h, quote: firstWords(last.text) }],
          },
        ];
      }
      return reply(types.length ? types.join("+") : "snapshot", out);
    }
    throw new Error("the ideas responder does not know this request");
  };
  return { respond, calls };
}
