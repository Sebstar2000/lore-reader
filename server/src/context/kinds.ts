// SPDX-License-Identifier: AGPL-3.0-only
// Question kinds for budget sizing (BND-37, OD-4 option A): nearest centroid over labelled examples, never
// keyword patterns alone. With an embedder (the bundled model on a server) the examples and the question
// are embedded; without one (offline tools, evals, a server whose model is not installed) the same
// examples are compared as hashed character-trigram vectors, which is deterministic. When the nearest
// centroid is not clearly nearer than the next, the kind is `default`, the safe middle budget.
import type { TurnScope } from "../ai/types.ts";

export const questionKinds = ["moment", "detail", "broad", "chat"] as const;
export type QuestionKind = (typeof questionKinds)[number] | "default";

/**
 * Labelled examples, written for this purpose (no book text). `moment`: the page or passage in front of
 * the reader; `detail`: one fact about a person, place or thing; `broad`: themes, arcs, summaries, change
 * over the book; `chat`: talk with the voice that needs little grounding.
 */
export const kindExamples: Record<(typeof questionKinds)[number], string[]> = {
  moment: [
    "What just happened in this scene?",
    "What does this sentence mean?",
    "Why did she say that here?",
    "Can you explain this paragraph?",
    "What is going on on this page?",
    "Who is speaking in this passage?",
    "What does this word mean in this line?",
    "Why is this moment important?",
    "I don't understand what happened just now.",
    "What is the tone of this passage?",
  ],
  detail: [
    "Who is the doctor?",
    "Where does he live?",
    "What is the name of the ship?",
    "How old is the girl?",
    "When did they first meet?",
    "Who owns the house on the corner?",
    "What was in the letter?",
    "Which city is the story set in?",
    "What is her job?",
    "Who was at the dinner?",
  ],
  broad: [
    "What are the main themes so far?",
    "Summarise the story up to here.",
    "How has the main character changed since the beginning?",
    "What is the relationship between the two brothers?",
    "What is the author arguing overall?",
    "Give me a recap of everything so far.",
    "How do the different parts of the book connect?",
    "What patterns have you noticed across the chapters?",
    "Compare the two friends.",
    "What is the book really about?",
  ],
  chat: [
    "Thank you!",
    "Hello there.",
    "That makes sense, thanks.",
    "What do you think of that?",
    "Interesting. Go on.",
    "Can you say that more simply?",
    "Why?",
    "Ok.",
    "Tell me more.",
    "Do you like being asked questions?",
  ],
};

export type Embed = (texts: string[], turn?: TurnScope) => Promise<{ vectors: Float32Array[]; spaceId: string }>;

export interface KindResult {
  kind: QuestionKind;
  /** How it was decided, for the trace (BND-42). */
  method: "embedding" | "trigram" | "default";
  score: number;
  margin: number;
}

const dims = 1024;
/** Below these the classifier is unsure and answers `default`. */
const thresholds = { embedding: { score: 0.5, margin: 0.02 }, trigram: { score: 0.12, margin: 0.015 } };

function normalise(v: Float32Array): Float32Array {
  let n = 0;
  for (const x of v) n += x * x;
  n = Math.sqrt(n) || 1;
  return v.map((x) => x / n);
}

function fnv(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193) >>> 0;
  return h;
}

/** A hashed character-trigram vector of a text's words. */
export function trigramVector(text: string): Float32Array {
  const v = new Float32Array(dims);
  for (const w of text.toLowerCase().match(/[\p{L}\p{N}']+/gu) ?? []) {
    const s = ` ${w} `;
    for (let i = 0; i + 3 <= s.length; i++) {
      v[fnv(s.slice(i, i + 3)) % dims]! += 1;
    }
  }
  return normalise(v);
}

const dot = (a: Float32Array, b: Float32Array): number => {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i]! * (b[i] ?? 0);
  return s;
};

function centroid(vs: Float32Array[]): Float32Array {
  const c = new Float32Array(vs[0]!.length);
  for (const v of vs) for (let i = 0; i < c.length; i++) c[i]! += v[i]!;
  return normalise(c);
}

function nearest(q: Float32Array, cs: Map<QuestionKind, Float32Array>, method: "embedding" | "trigram"): KindResult {
  const ranked = [...cs].map(([kind, c]) => ({ kind, score: dot(q, c) })).sort((a, b) => b.score - a.score);
  const [best, next] = ranked;
  const margin = best!.score - (next?.score ?? 0);
  const t = thresholds[method];
  if (best!.score < t.score || margin < t.margin) return { kind: "default", method, score: best!.score, margin };
  return { kind: best!.kind, method, score: best!.score, margin };
}

let trigramCentroids: Map<QuestionKind, Float32Array> | undefined;

/** The deterministic classifier: no model, no network. */
export function classifyTrigram(question: string): KindResult {
  trigramCentroids ??= new Map(
    questionKinds.map((k) => [k, centroid(kindExamples[k].map(trigramVector))] as [QuestionKind, Float32Array]),
  );
  if (!question.trim()) return { kind: "default", method: "default", score: 0, margin: 0 };
  return nearest(trigramVector(question), trigramCentroids, "trigram");
}

/** Classifies with an embedder when given one; centroids are cached per embedding space. */
export class KindClassifier {
  private readonly embed: Embed | undefined;
  private readonly centroids = new Map<string, Map<QuestionKind, Float32Array>>();

  constructor(embed?: Embed) {
    this.embed = embed;
  }

  async classify(question: string, turn?: TurnScope): Promise<KindResult> {
    if (!this.embed || !question.trim()) return classifyTrigram(question);
    try {
      const q = await this.embed([question], turn);
      let cs = this.centroids.get(q.spaceId);
      if (!cs) {
        cs = new Map();
        for (const k of questionKinds) {
          const r = await this.embed(kindExamples[k]);
          if (r.spaceId !== q.spaceId) return classifyTrigram(question);
          cs.set(k, centroid(r.vectors));
        }
        this.centroids.set(q.spaceId, cs);
      }
      return nearest(q.vectors[0]!, cs, "embedding");
    } catch {
      // No embedding right now: the deterministic classifier still works (fail visibly in the trace).
      return classifyTrigram(question);
    }
  }
}
