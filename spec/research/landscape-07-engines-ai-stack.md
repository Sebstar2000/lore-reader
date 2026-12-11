# Landscape 07: reading engines, fonts, embeddings, LLM stack, conversion

Phase 2 landscape report (Sonnet subagent).
Date: 2026-12-11

## Summary and recommendations

- **Engine:** Do not write a new engine from scratch, and do not adopt epub.js. Build the shared web engine on **Readium ts-toolkit** (BSD-3-Clause, actively released) for EPUB navigation and CFI-adjacent locators. Take **readium-css** (BSD-3-Clause) for typography and accessibility. Keep **foliate-js** (MIT) as the reference or fallback for MOBI/KF8, FB2 and CBZ, and for its CFI and overlayer code. Everything is permissive, so it sits cleanly under MPL-2.0. Store annotations against a canonical internal anchor (spine item + text-quote selector + optional CFI), not CFI alone.
- **Fonts:** All candidates are SIL OFL-1.1 (verified via Fontsource npm metadata). Bundle freely, unmodified, with licence texts. Mind Reserved Font Names if you subset or modify.
- **Embeddings:** Default to **bge-small-en-v1.5** (MIT, to verify) or **gte-small** (MIT, to verify) via transformers.js (Apache-2.0) + onnxruntime-node (MIT), stored in **sqlite-vec** (MIT OR Apache-2.0). Offer multilingual-e5-small (MIT, to verify) for non-English. Avoid shipping original EmbeddingGemma weights (Gemma Terms) as a default.
- **Local LLMs:** Speak the OpenAI-compatible protocol to Ollama (MIT), llama.cpp server (MIT) and vLLM (Apache-2.0); LM Studio is a closed-source app but free for work use since July 2025. Do not bundle weights; let users pull them. Flag Llama and Gemma as non-OSI.
- **LLM abstraction:** Write a **thin own interface** (about 200 lines) with OpenAI-compatible, Anthropic and Gemini adapters. Optionally wrap Vercel AI SDK (Apache-2.0) behind it. Avoid LangChain.js as a core dependency.
- **Conversion:** Use pdf.js (Apache-2.0) in-process; run Calibre `ebook-convert` and Pandoc only as optional external subprocesses (never bundled or linked).

## Reading engines

| Engine | Licence | Maturity (npm / repo evidence) | Fit |
|---|---|---|---|
| foliate-js | MIT (LICENSE verified) | Powers the Foliate GTK reader; npm 1.0.1, last npm modification Apr 2025 (use git, not npm) | Good: paginator (CSS columns in iframes), fixed-layout renderer, EPUB CFI parse/generate, overlayer for highlights, MOBI/KF8, FB2, CBZ, TTS SSML helper, search. API unstable, lightly documented, single maintainer. |
| epub.js | BSD-2-Clause | Last npm release 0.3.93 in Sept 2023; stable "latest" tag effectively frozen; 0.5 alpha stuck. De facto unmaintained. | Poor: known bugs in paged mode and iframe handling, weak accessibility. Do not adopt. |
| Readium ts-toolkit (`@readium/navigator`, `@readium/shared`) | BSD-3-Clause (verified) | npm navigator 2.19.0, modified 2026-12-10: very active | Good: Readium Web Publication Manifest model, EPUB reflowable and fixed-layout navigators, locators, preferences API, built on readium-css. Newer than the Kotlin/Swift toolkits; check the media overlay and TTS gaps. |
| Thorium Web | (not verified; likely BSD-3-Clause) | Reference reader app on ts-toolkit | Useful as UI/accessibility reference, not an engine. |
| Readium swift-toolkit / kotlin-toolkit | BSD-3-Clause (verified) | Mature, production use (Thorium, Palace) | swift-toolkit is a native Swift navigator (WKWebView underneath). Alternative to the shared-engine plan, but duplicates logic and breaks the "one engine" goal. Worth reading for locator and decoration semantics. |
| readium-css | BSD-3-Clause (npm @readium/css 2.0.5) | Maintained; used by all toolkits | Best-in-class CSS for user-controlled typography (font size, line height, letter/word spacing, themes, scroll vs paginated via CSS columns, hyphenation, RTL/CJK variants). |

Facts about approaches: paged mode in all of these relies on CSS multi-column layout inside an iframe or webview with horizontal translate. Scroll mode uses plain flow. Fixed layout is handled by foliate-js's FXL renderer and ts-toolkit's FXL navigator. Annotations: Readium uses "decorations" (overlay over Range rects), foliate-js uses an SVG Overlayer; both reanchor from CFI or Range. Word-level read-along: neither provides it. EPUB Media Overlays (SMIL) have only partial support, and Readium's TTS lives mostly in the native toolkits. Plan to implement your own word-wrapping (wrap text nodes in spans or use Range rects from a word index) with timing from your TTS provider. Accessibility: iframe-based rendering complicates screen readers; Readium makes it a first-class goal and ships user preferences for dyslexia-friendly spacing.

EPUB CFI libraries: foliate-js `epubcfi.js` (MIT) and epub.js's CFI (BSD-2). CFIs break across edits and are fragile with scripted content, so use them for interchange with other readers, not as primary storage.

**Recommendation:** Build on ts-toolkit plus readium-css as the layout/navigation layer behind your own thin "engine API" (open, goto, locate, decorate, setPreferences, wordHighlight). Keep an internal canonical format: normalised XHTML per spine item with stable block IDs, so annotations and AI chunking use IDs plus quote selectors rather than CFIs. This avoids a ground-up engine (months of pagination, RTL, FXL bugs) while keeping licence-clean MPL-2.0 compatibility. Fall back to foliate-js code for formats Readium does not parse.

## Fonts

All verified as OFL-1.1 through Fontsource packages (`@fontsource/opendyslexic`, `atkinson-hyperlegible`, `lexend`, `literata`, `bitter`, `source-serif-4`): OpenDyslexic, Atkinson Hyperlegible, Lexend, Literata, Bitter, Source Serif 4. OFL permits bundling, embedding and redistribution (also commercially) provided the licence text and copyright accompany the font, the font is not sold on its own, and modified versions do not use Reserved Font Names. Atkinson Hyperlegible Next is a newer Braille Institute release; its OFL status is assumed but not independently verified here. Bundling OFL fonts inside AGPL/MPL apps is fine; fonts are separate files, not linked code. Practical: ship WOFF2 subsets via Fontsource, keep OFL.txt per family, and load on demand to save weight. Whether OpenDyslexic improves reading is contested in research; present it as user choice.

## Embeddings and vector search

Runtime: `@huggingface/transformers` 4.3.2 (Apache-2.0), `onnxruntime-node` 1.31.1 (MIT), `sqlite-vec` 0.1.9 (MIT OR Apache-2.0, per npm). sqlite-vss (predecessor, Faiss-based) is deprecated; skip it. sqlite-vec is brute-force KNN, fine for single-book or personal-library scale.

Model weights (from general knowledge unless noted; Hugging Face was blocked, so all are unverified against model cards):
- all-MiniLM-L6-v2: Apache-2.0. Old, 384-dim, English, 256-token limit.
- bge-small-en-v1.5: MIT. 384-dim, 512 tokens. Good default.
- gte-small: MIT. 384-dim.
- nomic-embed-text v1.5: Apache-2.0, 768-dim with Matryoshka, long context; larger.
- multilingual-e5-small: MIT, 384-dim, 100 languages.
- snowflake-arctic-embed (small/medium): Apache-2.0.
- EmbeddingGemma (original, 308M): Gemma Terms of Use (non-OSI; Prohibited Use Policy; Google may restrict use; terms flow down on redistribution). Search results report an "EmbeddingGemma 2" under Apache-2.0; secondary sources only, verify before relying on it.

Pick one default model, pin its revision and record the model ID with every vector so re-embedding is possible.

## Local LLM runtimes and model licences

- **Ollama:** MIT (npm client verified MIT); OpenAI-compatible `/v1` endpoint; structured output via JSON-schema `format`.
- **llama.cpp server:** MIT (from knowledge); OpenAI-compatible; GBNF grammars and JSON-schema constrained decoding (strongest structured output of the local options).
- **vLLM:** Apache-2.0; OpenAI-compatible; guided decoding for JSON schema. GPU server oriented.
- **LM Studio:** proprietary closed-source desktop app; per its blog (July 8, 2025) free for use at work, no commercial licence needed. Terms page dated 2026; read before recommending. Exposes an OpenAI-compatible server. Do not bundle; document as a user-installed option.
- **Model weights** (all unverified here; search returned nothing on them): Llama 3/4 Community Licence (non-OSI: 700M MAU clause, attribution and naming rules, acceptable-use policy); Gemma Terms of Use (non-OSI; Gemma 4 reportedly moved to Apache-2.0, unverified); Qwen (most Qwen2.5/3 sizes Apache-2.0, some sizes use the Qwen licence, check per model); Mistral (Mistral 7B, Mixtral, Nemo, Small are Apache-2.0; some models use research or commercial licences); gpt-oss-20b/120b: Apache-2.0 with a usage policy. Lore should store only the model name and never redistribute weights.

## LLM abstraction libraries

- **Vercel AI SDK** (`ai` 7.1.4, Apache-2.0): good streaming, tool calling, structured output with Zod, many provider packages incl. OpenRouter (`@openrouter/ai-sdk-provider`, Apache-2.0). Cons: fast-moving majors (v7 now), large surface, provider quirks leak through.
- **LangChain.js** (`langchain` 1.6.11, MIT): heavy, many abstractions you will not need, historically churny. Not recommended.
- **LiteLLM:** Python proxy (MIT core with enterprise-licensed parts); would add a second runtime to a one-Node-server design. Reasonable only as an optional user-run gateway.
- **OpenRouter:** hosted aggregator over one OpenAI-style API; convenient BYO key; adds a third party and per-request markup, so make it one optional provider.
- **Thin own interface:** a `complete`/`stream`/`embed` contract with JSON-schema output, plus an OpenAI-compatible adapter (covers Ollama, llama.cpp, vLLM, LM Studio, OpenRouter) and native Anthropic/Gemini adapters. Keeps dependency and licence surface small, and spoiler-bounded context building stays in your code. The official `openai` SDK (Apache-2.0) can sit under the compatible adapter.

## Document conversion

- **pdf.js** (`pdfjs-dist` 6.5.438, Apache-2.0): text extraction and rendering in Node; PDFs reflow poorly, so offer "extract text" with a fixed-layout view.
- **EPUB:** parse natively (zip + OPF); no conversion needed. **MOBI/AZW3:** foliate-js (MIT) parses these; otherwise Calibre.
- **Calibre `ebook-convert`** (GPL-3.0): invoking it as a separate process via CLI is generally treated as "mere aggregation", so it does not make Lore GPL; do not bundle or link it, and do not ship it in a combined distribution without complying with GPL for that component. Documented as optional, user-installed. Sold school licences must not rely on it being present.
- **Pandoc** (GPL-2.0-or-later): same subprocess reasoning for DOCX/other to EPUB or HTML. Mammoth.js (BSD-2-Clause, unverified) is a permissive in-process alternative for DOCX.
- Security: run converters sandboxed, with timeouts and size limits, on untrusted uploads.

## Licence compatibility flags

- AGPL server consuming MIT/BSD/Apache libraries is fine. MPL-2.0 engine and apps can include BSD/MIT code (keep notices). Apache-2.0 into MPL-2.0 is fine; Apache-2.0 into GPL-2.0-only would not be, though that is not relevant here.
- A CLA allowing relicensing covers only your own and contributor code; third-party AGPL dependencies cannot be relicensed to schools. Keep the dependency set permissive so a commercial licence stays possible. Avoid any GPL/AGPL library in the server (e.g. Calibre/Pandoc must stay external).
- Non-OSI model terms: Llama Community Licence, Gemma Terms (including original EmbeddingGemma), some Qwen sizes. Do not redistribute these in a school offering; users download them themselves.
- LM Studio is proprietary; mention, never bundle.
- OFL fonts: keep licence files, avoid modifying with Reserved Font Names.
- App Store: MPL-2.0 is compatible with Apple distribution (file-level copyleft); AGPL is not suitable for the native apps, which matches your plan.

## Unverified items

- Hugging Face and many sites were blocked: all embedding and LLM weight licences above (except EmbeddingGemma's Gemma terms and its reported Apache-2.0 successor, from search snippets) are from memory.
- Atkinson Hyperlegible Next licence; Thorium Web licence; epub.js repo licence file (repo URL 404 on raw path, npm says BSD-2-Clause).
- Whether ts-toolkit currently supports media overlays, TTS or all FXL features; check its docs and issues.
- GitHub API access was unavailable, so repository commit dates and stars were not collected; maturity uses npm timestamps.
- LM Studio current terms (2026), llama.cpp/vLLM/Ollama licences (from knowledge), Mammoth and LiteLLM licence details.

## Sources

- https://registry.npmjs.org/epubjs
- https://registry.npmjs.org/@readium/navigator
- https://registry.npmjs.org/@readium/css
- https://registry.npmjs.org/foliate-js
- https://raw.githubusercontent.com/johnfactotum/foliate-js/master/LICENSE
- https://raw.githubusercontent.com/readium/ts-toolkit/develop/LICENSE
- https://raw.githubusercontent.com/readium/swift-toolkit/develop/LICENSE
- https://raw.githubusercontent.com/readium/kotlin-toolkit/develop/LICENSE
- https://registry.npmjs.org/pdfjs-dist
- https://registry.npmjs.org/ai
- https://registry.npmjs.org/langchain
- https://registry.npmjs.org/@huggingface/transformers
- https://registry.npmjs.org/onnxruntime-node
- https://registry.npmjs.org/sqlite-vec
- https://registry.npmjs.org/@fontsource/opendyslexic (and atkinson-hyperlegible, lexend, literata, bitter, source-serif-4)
- https://registry.npmjs.org/@openrouter/ai-sdk-provider
- https://ai.google.dev/gemma/docs/embeddinggemma
- https://ai.google.dev/gemma/terms
- https://mixed-news.com/en/google-embeddinggemma-2-apache-2-0-ungated-gemma-licence-gate
- https://www.lmstudio.ai/blog/free-for-work
- https://lmstudio.ai/terms
