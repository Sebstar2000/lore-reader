# D07: Language scope

Status: **confirmed by the owner**.

## Decision
English UI and English books in the first release, tested and evaluated in English. Nothing in the data model or pipeline assumes English: text direction, quotation-mark conventions, hyphenation, the embedding model and the TTS voice are configurable per book language. UI strings are externalised from the start.

## Amendment (2026-12-13, after the independent review)
English only for now; other languages are tackled later. The design is **not yet fully language-neutral**, and the pack says so rather than building plug-ins now: the bundled embedding model is English-only, the term index assumes word boundaries, quotation detection follows English conventions, and read-aloud normalisation is English. Every book records its `lang`, and these components are chosen through it, so adding a language means adding components, not migrating data.
