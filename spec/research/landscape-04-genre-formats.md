# Landscape 04: Genre-specific formats and tools

Phase 2 landscape report (Sonnet subagent).
Date: 2026-12-11

## Summary and recommendations

- Use Standard Ebooks (SE) EPUBs as the gold-standard input for drama and verse. Their markup is semantic and their tooling and manual are CC0. Treat SE as the best-case parser path, and build heuristics for everything else.
- Make TEI P5 (subset: `div type=act|scene`, `sp`, `speaker`, `l`, `lg`, `stage`) Lore's internal interchange shape for drama and verse, not necessarily its storage format. It maps cleanly to the planned entities (speeches, stanzas, lines). Export to or import from TEI is a cheap interoperability win.
- Avoid NC-licensed corpora as bundled data. Folger Digital Texts are the main risk: licensing is stated inconsistently (see Unverified). Treat as user-supplied import only.
- Poetry: use the CMU Pronouncing Dictionary (permissive) plus a small in-house stress/rhyme module. Do not make an LLM the scansion authority. Use LLMs for interpretation (theme, imagery, paraphrase), with deterministic scansion as the grounding input.
- Argument mapping: adopt a minimal claim/support/attack graph (Kialo/Argdown/AIF-lite) and let the LLM extract it, with spans linked to source text. Cap map size and show only the focal subtree. Argdown (MIT) is a sensible text export format.
- Build heuristic detectors (speaker labels, verse lines) as scored classifiers with a confidence value and a user-visible "structure quality" flag, falling back to plain reading when confidence is low.

## Drama and verse markup (TEI, Standard Ebooks, Gutenberg, DraCor, Folger, EPUB semantics)

**TEI.** The TEI Guidelines (chapters on Performance Texts and Verse) define `<sp who="">` with `<speaker>`, `<l>` (line), `<lg>` (line group), `<stage>`, `<castList>`, and `<div type="act|scene">`, with `<head>` titles. `part`/`@part` handles split lines (shared verse lines across speakers). TEI Lite and TEI Simple are reduced customisations (TEI Simple was built for processing early English texts and is no longer actively developed). The Guidelines are published under CC BY and a BSD-2 licence for code samples, so they are compatible with AGPL/MPL use as a design reference. Lesson: TEI's split-line `@part` and `@who` attribution are the details that naive models miss. Include them.

**Standard Ebooks.** Per the SE Manual of Style: plays are laid out as tables, one row per speech, with `epub:type="z3998:persona"` on speaker cells and stage directions marked in the manual's drama patterns. The `<body>` carries `z3998:drama`. Verse inside a speech is wrapped in an element typed `z3998:verse`, and whole poems use poem-level z3998 semantics (exact poem-level term to be checked against the manual). SE's manual and tooling are released under CC0, and SE says its own contributions to the ebooks are dedicated to the public domain (CC0), though the underlying texts must be public domain in the US. Practical consequence: parse tables with persona cells; do not assume `<p>` dialogue. The "How to conquer complex drama formatting" page documents the edge cases (split lines, entrances).

**Project Gutenberg.** HTML/EPUB is produced from volunteer markup and is mostly presentational: speaker names in bold or small caps, stage directions in italics or brackets, verse as `<br/>`-separated lines inside `<p>` or `<div class="poem">`/`<div class="stanza">` classes (conventions differ per volunteer). Not semantic. Gutenberg texts are public domain in the US but the PG trademark and licence text must be handled per their terms (the licence boilerplate can be stripped for use of the underlying text only if the PG name is not used; check their terms before redistribution).

**DraCor.** DraCor (Drama Corpora Project) hosts TEI-encoded corpora (German, Russian, Shakespeare, etc.) with a REST API (eXist-db backend) that returns cast lists, network data, and text splits. API code is open source (dracor-api, MIT verified). Corpus licences vary per corpus and per play (many CC0 or CC BY or CC BY-SA, some NC). Lesson: per-play licence metadata must be checked, not assumed. DraCor's encoding conventions (`<listPerson>`, `<sp who="#id">`, act/scene `div`s) are a good schema model.

**Folger.** Folger Digital Texts offer TEI, TEI Simple, plain text and others. Folger's own pages are inconsistent: some give CC BY-NC 3.0, the newer terms page says CC BY-SA 4.0. Treat as NC until confirmed. NC is incompatible with an AGPL project that wants free redistribution, so do not bundle.

**EPUB 3 structural semantics.** The EPUB Structural Semantics Vocabulary has `epub:type` values like `chapter`, `part`, `epigraph`, `poem`-adjacent items are not defined; the drama and verse terms come from the z3998 (Z39.98) vocabulary that SE uses (`z3998:drama`, `z3998:persona`, `z3998:stage-direction`, `z3998:verse`, `z3998:poem`, `z3998:scene`). Practical rule: read `epub:type`, then ARIA `role`, then CSS class heuristics, in that order.

**Heuristics for unstructured EPUBs.**
- Speakers: short line (<30 chars), mostly uppercase or small-caps or bold, ending with a period or colon, repeating many times; build a speaker lexicon from the cast list ("Dramatis Personae") and match case-insensitively. Accept speaker label only if it recurs at least 3 times or appears in the cast list.
- Stage directions: italic or bracketed or parenthesised, begin with Enter/Exit/Exeunt/Aside; stage-direction lines also appear mid-speech.
- Acts and scenes: headings matching `^(ACT|SCENE)\s+[IVXLC\d]+` and the Latin Actus/Scena variants.
- Verse vs prose: line-break density (`<br>` or one-line `<p>`), consistent short line length (rag-right), initial capital on each line, indentation classes, syllable count near 10 or 8. A paragraph of >70 chars lines with wrapping is prose.
- Always emit a confidence score and keep the raw text so a user can correct.

## Poetry scansion and analysis

- **CMU Pronouncing Dictionary** (about 134k words, ARPAbet with stress digits). Carnegie Mellon's notice allows unrestricted use including commercial; some packages list it as BSD-2 or public domain. Compatible with AGPL and MPL. Best default for syllable and stress lookup and rhyme (compare phonemes from the last stressed vowel).
- **Prosodic** (Ryan Heuser et al., Python): rule/constraint-based metrical parser producing optimal parses. Licence not verified here (may be GPL-family); verify before linking. If GPL-3, it is acceptable for AGPL-3.0 server code but not for MPL-2.0 clients linking directly, and it would need to be isolated as a separate process.
- Other options: `pronouncing` (MIT, CMUdict wrapper, includes rhyme helpers), `nltk` CMU corpus (Apache-2.0), Poesy and similar small scanners (accuracy and licences not verified).
- **Accuracy.** Rule-based scansion on regular iambic pentameter is roughly good; real verse has promotion, demotion, elision, and historical pronunciation (for example "-ed" syllabic in older texts), and OOV words need a grapheme-to-phoneme fallback. Results are inherently ambiguous, so present them as a best parse with alternatives.
- **LLMs.** Known weakness: tokenisation hides syllables, so models miscount syllables, mislabel stress, and confidently invent meter, particularly for older or non-English verse. Rhyme identification by sound is also error-prone. Recommendation: compute syllables, stress and rhyme scheme deterministically, then give the LLM those results as context for commentary. Have the LLM only flag deviations.
- Schema: store poem, stanza, line, with per-line syllable count, stress string, meter label, and rhyme letter, each with a source (`computed`, `llm`, `user`).

## Argument mapping

- **Argdown** (argdown.org, MIT verified for the main repo): markdown-like plain-text syntax for statements, `[Title]` nodes, `+`/`-` support/attack relations, argument reconstructions with premises and conclusions. Has a parser, CLI, and VS Code tooling, and exports to JSON, DOT, and others. Good as an export format and as an LLM-friendly output target (compact, validatable by parsing). Also supports argument reconstruction (numbered premises leading to a conclusion), which suits philosophy.
- **Kialo**: product, closed-source, with a pro/con tree of claims. Lesson: strict tree structure, one claim per node, and a thesis at the root keeps maps readable. Do not copy its content or branding; its content is user generated and under Kialo's terms.
- **Rationale / MindMup**: proprietary tools (MindMup has an open-source core in part; licence not verified) using box-and-arrow layouts with reasons and objections. Lesson: colour-coded support/objection and a visible "therefore" structure.
- **AIF** (Argument Interchange Format; Chesñevar et al. 2006) and AIFdb/Argument Web: an ontology with I-nodes (information) and S-nodes (schemes such as inference, conflict, preference). Heavyweight, but its scheme concept is a useful optional layer. Academic data is mostly CC BY or CC BY-NC (verify per corpus).
- **Argument mining research.** Tasks: argumentative component detection, claim/premise classification, relation classification (support/attack). Annotated corpora (for example persuasive essays) are small and domain-specific. LLMs perform decently on extraction, but with known issues: they merge or split claims inconsistently, impose structure on texts that are not argumentative, and hallucinate implicit premises. Mitigate by requiring a verbatim source quote for each node, and marking implicit premises as such.
- **Useful vs cluttered.** Useful: one thesis, depth at most about 3 levels shown, each node a short paraphrase plus a link into the text, collapse by default, scope to the current chapter or section, distinguish "author asserts" from "author reports" (objections that the author attributes to others). Cluttered: whole-book graphs, every sentence as a node, dense cross-links, unlabelled edges. For spoiler/progress safety, only show nodes whose source spans the reader has passed.

## Licence table

| Item | Licence | AGPL server | MPL clients | Note |
|---|---|---|---|---|
| Standard Ebooks manual and tooling | CC0 (manual verified by search snippet) | OK | OK | Texts: US public domain, SE additions CC0 |
| TEI Guidelines | CC BY (and BSD-2 for code) | OK | OK | Attribute when copying text |
| Project Gutenberg texts | US public domain, PG trademark terms | OK | OK | Strip or handle boilerplate per PG terms |
| Folger Digital Texts | CC BY-NC 3.0 and/or CC BY-SA 4.0 (conflicting) | Avoid bundling | Avoid | NC is incompatible; user-supplied import only |
| DraCor API code | MIT (dracor-api verified) | OK | OK | |
| DraCor corpus data | Varies per corpus/play | Check each | Check each | Some NC or SA |
| CMU Pronouncing Dictionary | Permissive (CMU notice; BSD-2 in some copies) | OK | OK | Keep copyright notice |
| Prosodic | Unverified | Check | Check if GPL | Isolate if GPL |
| Argdown | MIT (verified) | OK | OK | |
| Kialo content/product | Proprietary | No | No | Design inspiration only |
| AIF corpora (AIFdb) | Mixed, some NC | Check | Check | |

## Unverified items

- Exact current Folger licence (CC BY-NC 3.0 vs CC BY-SA 4.0); sources conflict.
- Prosodic's licence (the GitHub LICENSE path I tried returned 404) and the licences and accuracy figures of Poesy and other scanners.
- The exact SE poem-level semantic term and how table layout handles verse speech; read the current manual before coding.
- DraCor per-corpus licences and API rate limits; only the API code licence was checked.
- MindMup's and Rationale's licensing.
- Quantitative LLM scansion accuracy: no benchmark was found in this pass, so the weakness description is from general knowledge.
- The GitHub API was blocked for this session; licence checks used raw files for argdown and dracor-api only. TEI Guidelines licence details and PG terms are from memory.

## Sources

- https://standardebooks.org/manual/latest/single-page
- https://standardebooks.org/contribute/how-tos/how-to-conquer-complex-drama-formatting
- https://standardebooks.org/manual/1.9.0/single-page
- https://www.folger.edu/explore/shakespeares-works/download/usage-guidelines/
- https://shakespeare.folger.edu/terms-of-use
- https://www.folgerdigitaltexts.org/download/FDT_Documentation.pdf
- https://www.textgridrep.org/browse/48v3k.0?lang=de
- https://github.com/cmusphinx/cmudict
- https://pypi.org/project/cmudict/0.4.3/
- https://raw.githubusercontent.com/argdown/argdown/master/LICENSE
- https://raw.githubusercontent.com/dracor-org/dracor-api/main/LICENSE
- https://tei-c.org/guidelines/p5/
- https://dracor.org
- https://argdown.org
