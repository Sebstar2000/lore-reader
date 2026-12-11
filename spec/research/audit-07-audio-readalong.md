# Audit 07: Audio narration and word-level read-along

Phase 1 audit report (Sonnet subagent). Generic language; no copyrighted material.

## What it does
Lore turns book chapters into audiobooks with synchronized text highlighting.

- **Generation is local and admin-only.** An admin page or a CLI script (narrate-chapters) prepares per-chapter "paragraph configs": text, a text hash, character offsets, included/excluded flag, heading vs normal, pause-after, and an optional per-paragraph voice override. A job module (narration-jobs) posts a structured request to a separate local TTS service, which wraps two engines: Kokoro (fast, preset voices) and Qwen3-TTS (voice presets or cloning, with model-size and quantization options). The job module polls status and downloads the finished mp3 and a result containing per-paragraph and per-word timing.
- **No paid API.** The ElevenLabs/OpenAI prototype in `tts-prototype/` is superseded. Its manifest idea survived: one shared timing format regardless of engine.
- **Timing manifest.** The output is a per-chapter JSON file of paragraphs, each with sentences and words. Every item carries character offsets into the canonical paragraph text, start/end milliseconds, a match status (aligned, missed or estimated), and quality flags and an alignment-coverage ratio. The manifest also records source hash, variant id and audio SHA-256. Sentences are split with Intl.Segmenter. Words come from a Unicode word regex that tolerates apostrophes.
- **Mapping audio to text.** The player takes the audio clock, which a requestAnimationFrame loop reads, and finds the active paragraph. It uses that paragraph's index to pick the nth `<p>` in the article. It then locates the sentence and word by time. It converts the character offsets into a DOM Range by walking text nodes. Word highlighting is used only when alignment coverage is at least 0.7.
- **Rendering.** On desktop it uses the CSS Custom Highlight API. On iOS WebKit it deliberately uses SVG overlays attached to the document body, because a deleted range could stay painted. There are three modes (sentence+word, word only, off) and a follow-text option that scrolls or pages along.
- **Data model.** Narrations are "variants", each with engine, voice, speed, bitrate (default 64 kbps mono mp3) and per-chapter duration, hash and bytes. Variants are stored as files under the data directory: an index.json, configs, and per-variant chapter folders written via staging directories and swapped in. Jobs and per-user listening positions are in SQLite. Position has two slots (automatic every 15s, plus a user checkpoint), each holding time, paragraph id, word id and speed. It syncs per account.
- **Offline audiobooks (ADR-038).** This is a separate opt-in download. It shows its size first (a probe returns each narration's bytes and duration). It is keyed by (variant, chapter), shipped through the package/IndexedDB path rather than the service worker, and downloads timing manifests alongside. It is not staged, so a cancelled download keeps what it stored. One AudiobookPlayer reads through an AudioSource seam with network and offline implementations, with its own last-write-wins outbox for position.
- **Transport to the hosted beta.** The audio goes as a sibling `.audio.tar` beside the book package, onto a single volume. WI-081 (parked) proposes object storage with signed URLs.
- **Scale.** One 24-chapter book is about 350 MB at 96 kbps, so about 230 MB at 64 kbps. A 100-book library with one voice each is roughly 25–35 GB.

## What worked well
- **One timing manifest, one player.** The manifest is engine-agnostic. The player has no idea whether bytes come from the network or IndexedDB (the AudioSource seam).
- **Character offsets into canonical text.** Timing is anchored to source offsets, not to the spoken string. Whitespace normalization for speech replaces each whitespace character with one space, so offsets stay identical.
- **Graceful degradation.** A missing manifest still plays, seeks, changes speed and resumes by time. Low alignment coverage drops to sentence-level highlighting. Quality flags exist at paragraph, word and sentence level.
- **Content-addressed staleness.** The chapter source hash covers a script-pipeline version, paragraph hashes, include flags, kind, pause and voice. Old editions are flagged stale and never silently replaced. Regeneration needs an explicit opt-in.
- **Atomic publishing.** A new chapter is written to a staging directory and swapped in, and the old one is kept as "previous" until success. Published audio survives a failed regeneration.
- **Preview before commit.** The admin studio can synthesize the first two sections of a chapter as a cheap preview using the same code path.
- **Cost.** Local TTS means near-zero marginal cost per book. Bitrate was cut from 96 to 64 kbps for about 33% savings.
- **Offline decisions were well argued.** Never cache `/api/`, opt-in with size shown first, keep partial downloads, patch the two position slots independently. `undefined` means leave alone and `null` means erase.

## What was painful or fragile
- **Hard-wrapped source text.** Source paragraphs with line wraps made the engine treat each newline as a split, which produced audible mid-sentence pauses. The fix had three layers: whitespace normalization in Lore, normalization in a separately run local TTS service, and disabling the Kokoro newline split. It forced a pipeline version bump and regeneration of already-narrated chapters.
- **Manual operations.** Narration depends on a separate service that must be running, updated and restarted by the operator. The job module has only a simple health/status check. Jobs are polled, and interrupted jobs are reconciled when listed. Generation takes real wall time per chapter on a laptop.
- **Paragraph index to DOM mapping.** The highlight finds "the nth `<p>`" in the article. This breaks if the rendered reader adds, hides or splits paragraphs (images, part dividers, toggled content, hard-wrap changes, differing source structure). Offsets are against canonical paragraph text, so any divergence between narration-time text and the reader's DOM silently misaligns the highlight.
- **Forced alignment is imperfect.** Words can be marked missed or estimated, and a 0.7 coverage threshold is a heuristic.
- **iOS WebKit.** The custom highlight painting bug led to a fully separate overlay renderer. Offline on iOS exposed a lazy-chunk problem, so the player is now bundled with the reader shell. Several iOS dogfooding fixes came late.
- **Storage and transport.** Audio is tens of GB at library scale. The single-attach, region-locked volume and the full re-transfer on every push (no delta) make this painful, and the volume was extended to 20 GB as a stopgap. Multiple voice variants multiply the size. Codec choice (Opus) is unverified on iOS.
- **State is spread across files and SQLite.** The variant index is a JSON file, jobs and positions are in SQLite, and assets are in directories, so partial-state bugs are possible. Variant-level source hashes in batch jobs are computed differently from single-chapter ones.
- **Position sync complexity.** A dedicated outbox with last-write-wins and revision CAS was needed, adding to the sync surface alongside reading progress and annotations.

## Invariants that must hold
1. Timing offsets index the canonical (unmodified) paragraph text. Text normalization for speech must preserve character length and positions.
2. Every manifest binds to audio via audio SHA-256, variant id and source hash. Audio and manifest for a (variant, chapter) are published atomically and never half-replaced.
3. Any change to spoken-text rules, pauses, voices or paragraph segmentation changes the source hash and marks existing audio stale. Published audio is replaced only by an explicit user action.
4. Paragraph identity in the manifest must match paragraph identity in the reader. If the reader's paragraph structure changes, narration is stale.
5. Missing or poor timing never blocks playback. Time-based resume always works.
6. Authenticated audio is never put in the shared service-worker cache. Offline audio goes only through the explicit download path, is opt-in, and shows its size first.
7. Audio is keyed by (variant, chapter) so multiple voices coexist. Ids are validated before touching paths.
8. Listening position is per user, per book and per variant, and the two slots (automatic and checkpoint) are patched independently. Updating text must not wipe downloaded audio or position.
9. Narration is generated only on the operator's machine and ships as immutable artifacts, with no LLM or TTS cost incurred by readers.
10. Highlighting must not rely on engine-specific behavior (the iOS overlay fallback exists for correctness).

## Keep
- Engine-agnostic manifest schema (paragraph, sentence, word; offsets, ms, quality flags, coverage) and the AudioSource seam.
- Local TTS generation with a thin job abstraction, staging-then-swap writes, and hash-based staleness with an explicit regenerate.
- Per-paragraph config (include, heading, pause, voice override) and a preview-first workflow.
- Graceful degradation tiers: no manifest, sentence-only, word-level.
- Offline audiobook rules from ADR-038 and the two-slot position model.
- Separate download and accounting for audio vs text.
- Lower default bitrate and mono output for spoken word.

## Drop
- The ElevenLabs/OpenAI prototype (`tts-prototype/`) as a code path. Keep only its lesson: one shared manifest, with cost tables as background.
- The pillar-3 research memo as a source of truth. It is stale (Feb–Mar 2026) and mostly vendor survey.
- Reliance on "nth `<p>`" DOM lookup and a hand-rolled iOS/desktop dual highlight renderer, if the new reader can wrap tokens or anchor by stable ids.
- Shipping audio as a tar sidecar beside a book package and manually promoting it per environment.
- Per-field special cases that exist only because of the dual-store sync split, if the rebuild unifies the sync layer.

## Rethink
- **Anchoring.** Anchor paragraphs by stable ids or content hashes in the reader DOM, not by index. Consider generating narration from the same normalized block model the reader renders, so there is one source of truth for text and offsets.
- **Alignment.** Prefer engine-native or model-native timestamps where available. Otherwise keep forced alignment, but surface quality scores and test with a regression corpus of chapters that includes numbers, abbreviations, em-dashes and quotes.
- **Storage and delivery.** Immutable audio belongs in object storage with range requests and signed URLs, generated once and shared across environments (the WI-081 direction). Verify the codec (Opus or HE-AAC) on iOS before committing.
- **Pipeline ownership.** Make the TTS service a pinned, versioned dependency with health checks and a recorded engine/model version in each variant, so staleness can account for engine changes and not only Lore's script version.
- **Multi-voice and character voices.** Today there is only a per-paragraph voice override, with no per-speaker voice. Speaker attribution from ingestion could drive per-speaker voices, but the hard cases (unattributed quotes, thought, nested quotes, narrator/character blends) are not solved. This is an unresolved research item and should be decided before the data model is frozen (a speaker field on a span, not just a paragraph).
- **Interactive audio.** "Pause and talk to the speaking character" and voice chat are only ideas. They need spoiler-safe position (the audio position maps to a text position) and a latency budget that local TTS may not meet.
- **Unified position model.** Reading and listening positions could share one locator (text anchor plus time) so the reader and player cannot drift.
- **Cost and scale.** Decide up front whether narration is a per-book admin product or an on-demand per-user feature, since this drives storage, generation queues and caching.

## Key sources consulted (file paths only)
- /home/user/lore/docs/CURRENT_STATUS.md
- /home/user/lore/docs/RUNTIME-PATH.md
- /home/user/lore/docs/decisions/ADR-038-offline-audiobooks.md
- /home/user/lore/docs/log/2026-07-18-audiobook-hard-wrap-spacing-fix.md
- /home/user/lore/docs/ideas/narrated-read-along.md
- /home/user/lore/docs/research/pillar-3-voice-audio.md
- /home/user/lore/docs/work/WI-081.md
- /home/user/lore/docs/work/WI-082.md
- /home/user/lore/docs/work/WI-075.md
- /home/user/lore/docs/work/WI-070.md
- /home/user/lore/docs/architecture/offline-reader.md
- /home/user/lore/src/lib/types/narration.ts
- /home/user/lore/src/lib/server/narration.ts
- /home/user/lore/src/lib/server/narration-jobs.ts
- /home/user/lore/src/lib/components/AudiobookPlayer.svelte
- /home/user/lore/scripts/narrate-chapters.ts
- /home/user/lore/scripts/migrations/015-audiobooks.sql
- /home/user/lore/tts-prototype/README.md
