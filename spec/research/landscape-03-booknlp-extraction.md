# Landscape 03: BookNLP and extraction alternatives

Phase 2 landscape report (Sonnet subagent).
Date: 2026-12-11

## Summary and recommendation

Drop BookNLP from the core, as planned. It is English-only, last changed in July 2024, and pinned to an old Python/TensorFlow/PyTorch stack. The code is MIT. The weights' licence is not stated in the repo. Run an LLM-first pipeline with structured outputs, an incremental entity registry and a verification pass for quote attribution. Offer BookNLP-style tools only as optional plug-ins, not as dependencies. GLiNER (Apache-2.0 for the v2.1 weights) is the most practical optional add-on. A TypeScript ONNX route is plausible but unverified. fastcoref/LingMess and Maverick are Python-only and their weights licences are unverified, so leave them out.

## BookNLP verified findings

- **Languages:** The README says "(in English)". The constructor takes a language argument, and the code I read only wires up English. A separate French fork exists (a "BookNLPfr" paper turned up in search). Verified.
- **Maintenance:** The GitHub page shows 7 commits on main, 23 open issues, 4 open PRs, 954 stars and no GitHub releases. The latest commit is 2024-07-12 ("updated model URL"). Before that, the last real commit was 2021-12-03. PyPI has 1.0.8, uploaded 2024-07-12. Effectively unmaintained, with only a URL fix in nearly three years. Verified.
- **Code licence:** MIT (LICENSE file, copyright 2021 David Bamman; PyPI also says MIT). Verified.
- **Weights licence:** Not stated in the README or repo. The package downloads weights at runtime from a URL in the code. The mirrors on Hugging Face (found via search) label themselves MIT, but they are third-party copies. Training data includes LitBank (CC BY 4.0 per a search snippet), PreCo, SemCor and about 500 contemporary books that are not public domain. Treat the weights' provenance as unclear, so check before redistributing.
- **Quality (self-reported):** Big model: entity F1 90.0, coreference average F1 79.0, speaker attribution B3 89.9. Small model: 88.2, 76.4 and 86.4. The README itself says book-length coreference is an open problem and conflates entities. Independent work on the PDNC corpus reports about 78.5% average quote-attribution accuracy for BookNLP+ (a later variant), and about 53% earlier on non-explicit quotes. Different papers, so not a controlled comparison.
- **Hardware:** On a 99K-token book, the big model takes 15.4 min on a 2019 MacBook CPU, 5.2 min on a 10-core server and 2.2 min on a Titan RTX GPU. The small model takes 3.6, 2.4 and 2.1 min. The install pins Python 3.7 in the README and requires tensorflow>=1.15, which is a heavy sidecar.
- **Output positions:** Tokens carry byte onset and offset, which is useful for position stamping, but the spans come from one monolithic run over the whole book.

## Alternatives

| Name | Task | Code licence | Weights licence | Languages | Runtime |
|---|---|---|---|---|---|
| spaCy | tokenise, POS, dependency parse, NER | MIT (verified) | Per model; en_core_* models are MIT (unverified) | 70+ languages, models for about 25 | Python |
| GLiNER | zero-shot NER | Apache-2.0 (verified) | v2.1 models Apache-2.0 (search result); older `gliner_multi` reported CC BY-NC | Multilingual variant | Python; ONNX export exists, JS use via transformers.js or onnxruntime-node unverified |
| fastcoref / LingMess | coreference | Unverified (no LICENSE at the path I tried) | Unverified | English | Python |
| Maverick coref | coreference | Unverified | Reportedly non-commercial (unverified) | English-centred | Python |
| LitBank | annotated literary data | n/a | CC BY 4.0 (search snippet) | English | Data only |
| PDNC | quote-attribution corpus | n/a | Unverified | English | Data only |
| LLM quote attribution (Llama-3 paper) | quote attribution | n/a | Model-dependent | Any the LLM covers | API or local, TS-friendly |
| BookNLP | all of the above | MIT | Unclear | English | Python |

Notes:
- Literary research covers quote attribution (PDNC, character-embedding work) and character networks, mostly in English.
- A 2025 NAACL short paper reports that Llama-3 attributing a whole chapter's quotes in one pass matches or exceeds encoder baselines. It also proposes a memorisation check. The head-to-head with BookNLP+ is "on par" (search summary, not read in full).
- I could not reach huggingface.co from this environment (proxy 403), so weights licences rest on search snippets.

## LLM-first extraction: practices and pitfalls

These are practitioner recommendations. I did not test them.

**Chunking**
- Chunk by chapter or scene boundaries in reading order, with 1,500 to 4,000 word windows and a small overlap of 100 to 200 words.
- Number paragraphs and have the model cite paragraph ids. Map them back to byte offsets in code so every fact gets a deterministic position stamp, not a model-made one.
- Whole-chapter quote attribution gave better accuracy than one quote at a time (per the Llama-3 paper).

**Incremental registry**
- Pass the current registry (id, canonical name, aliases, one-line description) as context for each chunk.
- Ask the model to return one of three outcomes per mention: an existing id, a new entity, or ambiguous.
- Merge aliases deterministically (normalised names and titles). Queue merge proposals that need an LLM check, and never auto-merge on a bare surname.
- Keep a first-seen position per alias so spoiler-bounded views can hide later aliases or identity reveals.

**Quote attribution**
- Take quote spans from a deterministic quotation-mark detector, not from the LLM. Have the LLM only assign speakers.
- Add a verification pass: speaker must be in the registry, and must be plausible given who is present in the scene. Re-ask only quotes that are low-confidence or conflict with the dialogue turn pattern.
- Run a cheap check that the quoted text appears verbatim in the chunk.

**Cost estimate (about 100k words, roughly 135k tokens)**
- Input is about 135k tokens plus registry overhead of about 2k to 6k tokens per chunk across 30 to 60 chunks, so about 250k to 400k input tokens in total. Output is about 60k to 120k tokens of JSON.
- At an assumed cheap-model rate of $0.10 to $0.30 per million input tokens and $0.40 to $1.20 per million output, that is roughly $0.05 to $0.30 per book for one pass. A verification pass adds roughly 30 to 50%. These rates are assumptions, not checked against current price lists.

**Failure modes**
- Memorisation of famous books, so the model answers from training data and ignores the text (this also leaks spoilers).
- Registry drift, where one character splits into two or two characters merge, especially with shared surnames, family members and nicknames.
- Unreliable pronoun-only quotes, and dialogue with no attribution tags.
- Output truncation on long JSON, schema violations and nondeterminism between runs. Use constrained or structured output, per-chunk idempotent jobs and cached results keyed by chunk hash.
- Unreliable narrators and later identity reveals: an alias learned late should be stamped with the later position.
- Non-English quotation conventions such as dashes and guillemets, which need per-language quote detectors.

**TypeScript plug-in guidance**
- Fully in TS: the LLM pipeline, the quote detector and deterministic alias merging.
- Possible but unverified: GLiNER via ONNX in a TS runtime.
- Needs Python: spaCy, BookNLP, fastcoref and Maverick. Run these as optional sidecars only.

## Unverified items

- Whether BookNLP's weights have an explicit licence, and the exact download host.
- Licences of fastcoref, LingMess and Maverick code and weights.
- spaCy model licences and the language count.
- Whether GLiNER runs well through transformers.js or onnxruntime-node.
- PDNC licence.
- Exact figures in the Llama-3 versus BookNLP+ comparison (search summaries only).
- Cost figures (assumed prices, no measurements).
- Any 2025 to 2026 LLM benchmark for coreference at book scale (none found).

## Sources

- https://github.com/booknlp/booknlp
- https://raw.githubusercontent.com/booknlp/booknlp/main/README.md
- https://raw.githubusercontent.com/booknlp/booknlp/main/LICENSE
- https://raw.githubusercontent.com/booknlp/booknlp/main/setup.py
- https://pypi.org/pypi/booknlp/json
- https://github.com/booknlp/booknlp/commits/main
- https://raw.githubusercontent.com/urchade/GLiNER/main/LICENSE
- https://raw.githubusercontent.com/explosion/spaCy/master/LICENSE
- https://huggingface.co/urchade/gliner_multi-v2.1
- https://huggingface.co/superdrew100/booknlp_models/tree/main
- https://arxiv.org/html/2406.11380v3
- https://aclanthology.org/2025.naacl-short.62
- https://arxiv.org/pdf/2204.05836
- https://arxiv.org/html/2307.03734v1
- https://ar5iv.labs.arxiv.org/html/2311.03614
- https://github.com/dbamman/litbank
