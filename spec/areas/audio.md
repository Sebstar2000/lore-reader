# Audio narration and read-along

Area spec. Owns the **Audio API**: narrations, audio tracks, timing tracks and narration generation jobs.

## 1. Purpose and scope

**Order of work (owner decision, 2026-12-13, [D18](../decisions/D18-read-aloud-first.md)).** The first audio feature is **device read-aloud**: the browser's or operating system's own speech voices read the book aloud, with word highlighting from the platform's speech callbacks (section 4.0). It needs no provider, no generation, no storage and no model licences. **Generated narration**, the rest of this spec (narrations made by a `tts` provider, forced alignment, voice casts, audiobook-style exports with a choice of voices), is a later upgrade and is not built until device read-aloud is running. Its requirements stay here as the design for that upgrade.

Lore turns a book into a narration made by the configured `tts` provider. As it plays, the reader sees the words being spoken (read-along). Narration is optional: a book is fully readable without it, and a narration that exists plays with no AI provider configured (RL1).

In scope:

- generation as jobs (server or worker): blocks become speech units, speech units become audio, audio gets word timings;
- spoken-text normalisation that keeps every timing tied to canonical offsets;
- voice casts, the use of the `tts` and `align` roles, and recommended local defaults with their licences;
- timing tracks, atomic publication per section, staleness and explicit regeneration, preview;
- storage, codec and delivery;
- the playback model in the web app and the Apple apps: listening state, follow-text, speed, sleep timer, read-along tiers;
- offline audio download (with [sync-and-offline](sync-and-offline.md));
- after R1: pause-and-ask, multi-voice casts, expressive poetry readings and full-cast plays.

Not in scope: rendering the highlight (the engine does it), the provider adapters ([ai-providers](ai-providers.md)) and speech input.

## 2. Dependencies

**Foundation:** [product](../foundation/product.md), [architecture](../foundation/architecture.md) §1, §3, §5; [data model](../foundation/data-model.md) §2 (blocks, locators), §6 (ListeningState), §9 (Audio), §10 (Job); [invariants](../foundation/invariants.md); decisions D05, D06, D07, D16.

**Provides**

| Contract | Consumers |
|---|---|
| Audio API: list, estimate, preview, create, regenerate, delete narrations; section manifest; audio and timing fetch | [web app](web-app.md), [Apple apps](apple-apps.md), [server-and-admin](server-and-admin.md) |
| Timing conversion: audio position ↔ locator, one definition used by clients and server | web app, Apple apps, [conversation](conversation.md) (pause-and-ask) |
| Speech-unit hint vocabulary that facets fill in (facet contract part 7) | [genre profiles](../genres/README.md) |

**Uses**

| Contract | Owner | For |
|---|---|---|
| Canonical text API | [library-and-import](library-and-import.md) | blocks, sections, units, content versions, remap |
| Job and lease protocol, cost estimate | [ingestion](ingestion.md) | narration jobs, worker leasing |
| Provider layer: `speak`, `align`, voice listing, budgets | [ai-providers](ai-providers.md) | synthesis and alignment (RL2, RL3) |
| Engine API: read-along decoration, follow mode, locate | [reading-engine](reading-engine.md) | highlighting and page following |
| Sync protocol, offline downloads | [sync-and-offline](sync-and-offline.md) | ListeningState, offline audio |
| Boundary service, voice listing, conversation API | [boundary-and-context](boundary-and-context.md), [conversation](conversation.md) | pause-and-ask (after R1) |
| Auth, roles, storage accounting, backups | [server-and-admin](server-and-admin.md) | permissions, quotas |

## 3. User stories

1. As a reader, I press play and hear the book from where I am reading, with each word highlighted as it is spoken, and the page follows along.
2. As a reader, I listen on my phone with the screen locked, offline, at 1.4x speed, with a sleep timer, and my place is on my Mac later.
3. As an admin, I pick a TTS voice from a short preview, see the cost, time and storage estimate, and start narrating a library book. I can listen to chapter 1 while later chapters generate.
4. As an admin, after a book is re-imported, I see which sections of its narration are out of date, and I regenerate them when I choose.
5. As a reader of a poem, I hear pauses at line ends and longer pauses between stanzas, never a pause in the middle of a sentence.
6. As a reader with a slow device or a poorly aligned section, I still get sentence highlighting, or plain playback, without errors.
7. After R1: as a fiction reader, I pause the audio and talk to the character who was speaking, within what I have heard.
8. After R1: as a drama reader, I hear each character in their own TTS voice, with stage directions read by a narrator or skipped.

## 4. Requirements

### 4.0 Device read-aloud (first)

- **AUD-40** The web app MUST offer read-aloud through the browser's speech synthesis (the Web Speech API) and the Apple apps through the system speech synthesiser, using voices installed on the device. No book text leaves the device for speech, and no AI provider is needed.
- **AUD-41** Read-aloud MUST speak from the same **speech units** as generated narration (AUD-5 to AUD-10: block rules, spoken-text normalisation with offset maps, pauses from hints, facet hints), so pronunciation fixes and facet rules apply to both, and every spoken word maps to a canonical range.
- **AUD-42** Word highlighting MUST come from the platform's word or boundary callbacks, mapped through the speech unit's offset map to canonical locators, and painted by the engine's read-along decoration (`readAlongSpeak`; the engine emits `readAlongWord` when a word is tapped, ENG-36). Where a platform or voice gives no word callbacks, highlighting falls back to the sentence or block being spoken (the tiers of AUD-32).
- **AUD-43** Read-aloud MUST offer play and pause, previous and next sentence or paragraph, speed (within what the platform allows), voice choice from installed voices for the book's language, follow-text as in AUD-31, and a sleep timer. Position is kept in ListeningState as a locator (no audio time exists).
- **AUD-44** Listening by read-aloud counts as reading as SYNC-27 defines: the frontier advances by the block being spoken, at the end of each block when no word callbacks exist. Skipping and choosing a new start point are jumps.
- **AUD-45** The Apple apps SHOULD keep speaking in the background with lock-screen controls where the platform allows it for speech synthesis (verify); the web app speaks while its tab is open.
- **AUD-46** No bundled speech or alignment component, now or with generated narration, may carry a GPL or non-commercial licence in its code, weights or transitive dependencies, including phonemisers; such a component may only run as a separate process the admin installs (D05, review A8).

### Narrations and permissions (generated narration, later)

- **AUD-1** A narration MUST belong to one book and target the book's current content version (data model §9). A book MAY have several narrations (different voice casts). One of them is the book's default.
- **AUD-2** Narrations MUST be created only on explicit request. Admins MAY create them for any book. The owner of a private book MAY create them for that book. Members MAY create them for library books only if the admin enables this. Narrations are visible to everyone who can access the book (P2).
- **AUD-3** Before any generation, the server MUST show a cost estimate (RL3): characters to synthesise, provider cost where known, expected wall time, and expected storage size. Budgets MUST fail closed.
- **AUD-4** A preview MUST synthesise about 30 to 60 seconds from the start of the first body section, or a chosen section, through the same pipeline, with timings, without publishing it.

### Speech units and spoken text

- **AUD-5** Generation MUST turn the blocks of each section into an ordered list of **speech units**. A speech unit holds the spoken text, a map from spoken-text ranges to canonical `(blockId, offset, length)`, a role in the voice cast, a pause after it, and optional hints. A unit covers one block or part of a block (a quotation spoken by another voice); it never spans blocks (review 3.3), so sentence and word timings always fall inside one block. An enjambed verse sentence is several units joined by the `joinNext` hint: they are sent to the synthesiser in one request with no pause, and the returned word timings are split back per unit.
- **AUD-6** Spoken-text normalisation MUST NOT change canonical text. It MUST record, for every spoken word, the canonical range it stands for. Expansions map to their source token: "1846" spoken as four words maps to one source range. Text that is skipped maps to nothing and gets no timing.
- **AUD-7** Normalisation MUST handle, for English in R1: cardinals, ordinals, years, roman numerals in headings, currency and common abbreviations (no sentence break after "Mr."). It MUST skip note-reference marks and footnote markers. Small-caps or all-caps words are read as words, not spelt out. Rules live in a per-language module (D07), and their version is part of the pipeline version.
- **AUD-8** Pauses MUST come only from speech-unit pause values and hints, never from whitespace or line breaks in source text. Text sent to a provider MUST contain no newline characters. Long units MUST be split for the provider only at sentence boundaries, and the joins MUST NOT add silence.
- **AUD-9** Default rules per block type (all profiles, R1):

| Block | Default |
|---|---|
| `heading` | spoken, medium pause after |
| `paragraph`, `quote` | spoken, short pause after |
| `line` | spoken; short pause at line end, long pause at stanza end (`stanzaId` changes); no pause where a sentence runs on into the next line |
| `speaker` | single-voice cast: spoken by the narrator; multi-voice: not spoken (setting: always, on change, never) |
| `stage` | narrator voice (setting: narrator or skip) |
| `figure` | caption spoken if present (setting); alt text not spoken by default |
| `table` | skipped with a short spoken note |
| `note`, `separator` | notes skipped; separator is a long pause |

  Sections with role `body` and `part` are narrated. `front` and `back` are optional per narration; `notes` sections are not narrated.
- **AUD-10** Facets MAY change these rules through the facet contract's audio part, using only this hint vocabulary: `pauseAfter` (none, short, medium, long, or ms), `role` (narrator, an entity id, `stage`, or skip), `joinNext` (synthesise with the next block as one phrase), `announce` (speak a label before the unit), and `prosody` (optional expressive hints, ignored by providers that do not support them). Area code MUST NOT branch on genre or facet names.
- **AUD-11** A narration MAY have a per-book pronunciation list (word to respelling), edited by whoever may create the narration. It is part of the speech hash.

### Voice casts and providers

- **AUD-12** A voice cast MUST have a default narrator **TTS voice** (a provider binding, the provider's voice id and settings). After R1, a cast MAY assign a TTS voice per speaker entity and to the `stage` role. Roles with no assignment fall back to the narrator.
- **AUD-13** All synthesis and alignment MUST go through the `tts` and `align` roles of the provider layer (RL2). This area needs from those roles: a TTS voice list with language, sample and licence note; `speak` and `align` with the signatures defined in [ai-providers](ai-providers.md) §6 (the one definition; review A27), returning word timings in spoken-text offsets where the engine provides them; capability flags (native timings, hint support, maximum input, languages); and the model version actually used.
- **AUD-14** Word timings MUST come from, in order of preference: engine-native timings; forced alignment through the `align` role; estimated timings (unit duration spread by syllable or character count). Each word MUST carry a status (data model §9) and each timing entry its method. Unit start and end times are always measured, so timings are never estimated across units.
- **AUD-15** Speech units SHOULD end at sentence boundaries, so sentence timings are measured even when word timings are estimated.
- **AUD-16** A narration's TTS voice MUST support the book's language. R1 reads foreign-language spans (`lang` marks) with the narrator voice.

### Generation jobs and publication

- **AUD-17** Generation MUST run as a job of kind `narration` through the job and lease protocol, scoped to (book, narration), with one step per section in reading order (RL4). A step whose speech hash already matches its published track is skipped.
- **AUD-18** The server MUST build speech units and include them in the job input, so normalisation has one implementation and version. A worker MAY lease the job, run `speak` and `align` with its own bindings, and upload encoded audio and raw timings. The server validates and stays the only writer.
- **AUD-19** Validation before publication MUST check: every word maps to a range inside its block's text; times increase within each entry and stay inside the audio duration; the audio hash matches the upload; coverage is computed.
- **AUD-20** A section's audio track and timing track MUST be published together in one step. The previous published version MUST keep being served until the new one is complete, and is purged later. A failed or cancelled step leaves the previous version in place.
- **AUD-21** Published sections MUST be playable while later sections are still being generated.

### Staleness

- **AUD-22** Each published section MUST record a **speech hash** over its speech units (spoken text, maps, block ids, roles, pauses, hints), the resolved TTS voices and settings, provider and model version, pronunciation list and pipeline version (speech-unit builder, normaliser, facet audio rules and facet versions).
- **AUD-23** When the book gets a new content version, the server MUST recompute speech hashes. Sections with an unchanged hash carry forward to the new content version without regeneration. The others become `stale`. A change to the voice cast, settings or pipeline version also marks the sections it affects as `stale`.
- **AUD-24** Stale sections MUST stay playable, with a visible "narration is out of date" note. Read-along runs only for blocks whose id still exists with unchanged text. Regeneration MUST happen only by explicit action.

### Storage and delivery

- **AUD-25** Audio MUST be mono speech, one file per section, at the codec decided in OD-1. Files are immutable and named by hash under `/data/audio/<narrationId>/`.
- **AUD-26** Timings MUST refer to the decoded presentation timeline: encoder delay and padding are corrected, so the same time means the same word on every client.
- **AUD-27** Audio delivery MUST support HTTP range requests, strong ETags and long-lived caching of immutable files. Access MUST be authorised per request by the session or by a short-lived token bound to the user and the one track, so native players can stream (P2).
- **AUD-28** Admins MUST see storage used per narration and per book, and MAY delete narrations. Deletion is soft, with a retention period before files are purged.

### Playback

- **AUD-29** ListeningState MUST be separate from ReadingState and sync through the sync protocol (RL5). It stores the section, the time in ms, and the locator derived from them, so a position survives regeneration.
- **AUD-30** Clients MUST convert between audio position and locator only through the shared timing-conversion definition. Audio → locator: the word whose interval contains the time, else the last word started, else the start of the block. Locator → audio: the start of the word at or before the offset, else the start of the next narrated block.
- **AUD-31** "Play from here" MUST start at the current reading position. In **follow-text** mode the engine highlights and turns pages or scrolls with the audio. When the reader moves away by hand, following pauses until they tap "back to audio".
- **AUD-32** Read-along MUST offer three tiers, chosen per timing entry: **word** (coverage at or above a threshold, default 0.7 to be tuned by evals), **sentence**, and **none**. The reader may cap the tier. Playback, seeking, speed and resume by time MUST work with no timing track (RL1).
- **AUD-33** Players MUST offer play and pause, skip back and forward (15 s), previous and next sentence or paragraph from timings, a section list, speed from 0.5x to 3x with pitch kept, and a sleep timer (duration or end of section, with a short fade). Device read-aloud has no audio time and cannot fade: it offers the controls of AUD-43 (sentence and paragraph skips, speed, sleep timer stopping at the end of a sentence), and the time-based skips, the player's section list and the fade come with generated narration.
- **AUD-34** Apple apps MUST play in the background, show lock-screen and Now Playing controls, and handle interruptions and route changes. The web app SHOULD use the Media Session API. The web app streams only (D16).
- **AUD-35** Listening counts as reading as [sync-and-offline](sync-and-offline.md) SYNC-27 defines: continuous playback in counting sections is reported as reading spans (through the timing track where one exists, otherwise by block); seeking and skipping are jumps; listening in apparatus never moves the frontier (B6).

### Offline audio

- **AUD-36** In the Apple apps, offline audio MUST be a separate opt-in download per narration, for the whole book or chosen sections, with its size shown before it starts. Each section downloads with its timing track and is promoted only when complete and hash-checked. Cancelling keeps completed sections. Updating book text MUST NOT delete downloaded audio or listening state.
- **AUD-37** A downloaded section whose published hash has changed MUST be shown as outdated and stay playable until the reader updates it. An unknown state is never reported as outdated. Local stores follow P7.

### Pause-and-ask (after R1)

- **AUD-37a** Speaker attribution in timing tracks (a speech unit's role entity) is book knowledge: it MUST be served to clients only through the bounded data layer, and a segment whose speaker's identity is established later than the listening position is voiced and labelled as the narrator (review A19).
- **AUD-38** A single gesture SHOULD pause playback and open a conversation with whoever is speaking at the audio position: the speech unit's role entity in a multi-voice cast, else the block's speaker attribution if the profile has one, else the profile's default voice (the book, the narrator or the author).
- **AUD-39** The client MUST send the audio position. The server converts it to a locator with AUD-30 and passes it to the boundary service as the visible range (BND-1). Because listening advances the frontier (SYNC-27), the reader point then sits at the audio position even after listening with the screen locked, when the stored reading position has not moved (review A14). The boundary stays capped by the stored frontier plus the tolerance (B1, B2), and voice availability is checked on the server (B9). Real-person rules (S2, S3) and the simulation label (S1) apply as in any conversation.

## 5. Invariants

Enforced here: R1 (playback without AI), RL2 and RL3 (provider seam, budgets), RL4 (single-runner, resumable jobs), RL5 (ListeningState revisions), P2 (audio access follows book access), P7 (offline stores), B3 and B9 (pause-and-ask reads), B6 (apparatus), C4 (book text goes only to the configured `tts` and `align` providers).

Area invariants:

| Id | Invariant |
|---|---|
| AUD-I1 | Every timing word resolves to `(blockId, offset, length)` in canonical text of the narration's content version. There is no other audio coordinate. |
| AUD-I2 | Normalisation never alters canonical text. Skipped source text has no timing. Expanded text maps to its source token. |
| AUD-I3 | A section's audio and timing tracks change together or not at all. A reader never gets audio from one version with timings from another. |
| AUD-I4 | Published audio is never replaced or deleted except by explicit action. Staleness informs; it never regenerates. |
| AUD-I5 | Pauses come only from speech-unit values and hints, never from source whitespace. |
| AUD-I6 | Audio-to-locator conversion has one definition, and the web, Swift and server versions pass the same fixture vectors. |

## 6. Interfaces and contracts

Audio API (HTTP JSON, described in `api/`):

| Operation | Input | Output | Errors |
|---|---|---|---|
| `listNarrations` | book | narrations: cast summary, status per section, duration, size, stale sections | `book.not_found` |
| `listTtsVoices` | binding, language | TTS voices with sample and licence note | `audio.no_provider` |
| `estimate` | book, cast, settings, sections | characters, cost, wall time, bytes | `audio.language_unsupported` |
| `preview` | book, cast, settings, section? | temporary audio and timings | `budget.exceeded`, `audio.no_provider` |
| `createNarration` | book, cast, settings, sections | narration, job | permission, budget, provider |
| `regenerate` | narration, sections or `stale` | job | `audio.nothing_to_do` |
| `setDefault`, `deleteNarration` | narration | narration | permission |
| `getManifest` | narration | per section: track URL or token, codec, duration, size, hash, timing hash, status, contentVersion | `narration.not_found` |
| `getTimingTrack` | narration, section | timing track JSON | `section.not_ready` |
| `getAudio` | track | bytes; `Range` → 206 | 401, 404, 416 |

Job cancel and progress use the job protocol. ListeningState uses the sync protocol. Pause-and-ask uses the conversation API with an `audioPosition { narrationId, sectionId, ms }` field (after R1).

Timing track payload sketch:

```
{ narrationId, sectionId, contentVersion, audioSha256, coverage,
  entries: [{ blockId, startMs, endMs, method: native|forced|estimated, coverage,
              sentences?: [{ offset, length, startMs, endMs }],
              words: [{ offset, length, startMs, endMs, status: aligned|estimated }] }],
  segments?: [{ startMs, endMs, role }] }
```

## 7. Data model sketch

Refines data model §9 and §6. New fields are marked +.

| Record | Fields |
|---|---|
| Narration | id, book, content version (target), provider and model, voice cast, settings, status per section; + label, isDefault, language, pipelineVersion, pronunciations, createdBy, deletedAt |
| VoiceCast | default TTS voice; voice per speaker entity (after R1); + `stage` role voice |
| TTS voice ref (+) | provider binding id, provider voice id, settings (speed, blend), reported model version |
| SectionNarration (+) | narration, section, contentVersion, speechHash, status (`pending`, `running`, `ready`, `failed`, `stale`), error, current track ids, previous track ids, publishedAt |
| AudioTrack | narration, section, file (codec, duration, size, hash); + container, bitrate, sample rate, channels = 1, speechHash |
| TimingTrack | narration, section, entries as in §6; + audioSha256, coverage, per-entry `method` and `sentences` |
| ListeningState | user, book, narration id, audio position, revision; + sectionId, ms, derived locator |
| Job | kind `narration`; + narration id in its scope (RL4 keys "per book and facet"; for narration the key is book plus narration) |

Speech units are job inputs, hashed and kept with the job for replay. They are not reader data.

## 8. Decisions

> **Status, 2026-12-13:** the owner adopted every open recommendation in this section as recommended ([D25](../decisions/D25-open-recommendations-adopted.md)). Where D25 records a different outcome, D25 wins. Items still marked "verify" are checked when the milestone that builds them starts.

**Made here**

- **A1. Narrations are shared book artefacts**, created explicitly by admins (or private-book owners), not on demand per reader. This bounds storage and generation load and fits a household instance.
- **A2. Speech units with offset maps** are the only bridge between spoken text and canonical text (AUD-5, AUD-6). This lets normalisation expand freely without breaking offsets, and it already supports sub-block roles for later multi-voice prose.
- **A3. Timing ladder** native → forced → estimated, with per-word status and per-entry method and coverage.
- **A4. Recommended defaults and licences** (D05):

| Role | Default | Licence | Notes |
|---|---|---|---|
| `tts` local | Kokoro-82M through ONNX Runtime (kokoro-onnx or kokoro-js) | Apache-2.0 code; weights Apache-2.0 (verify on model card); kokoro-onnx MIT; ONNX Runtime MIT | Preset voices, CPU-capable, runs on server or worker. Use native token timings where the runtime exposes durations (verify), else align |
| phonemiser fallback | espeak-ng | GPL-3.0 | Only as an optional external process installed by the admin. Without it, rare words may be mispronounced. G2P alternative misaki (licence: verify) |
| `align` local | CTC forced alignment as in ctc-forced-aligner or torchaudio | BSD-2-Clause | Needs a permissively licensed English model (a wav2vec2 checkpoint; verify). MMS weights reportedly non-commercial: not a default |
| `tts` hosted, BYO key | providers with native word timings (Azure word boundaries, Polly speech marks, ElevenLabs timestamps; all verify) | provider terms | Providers without timings (for example OpenAI TTS, verify) use `align` |
| not defaults | XTTS-v2, F5-TTS weights, Fish Speech, OmniVoice and other non-commercial weights | non-commercial | Admins may configure them themselves |

  Voice cloning is not offered in R1.

**Open, with recommendations**

- **OD-1. Codec and container.** Options: (a) Opus mono at about 32 kbps in MP4 or CAF (libopus BSD; about 14 MB per hour); (b) AAC-LC or HE-AAC mono at 48 to 64 kbps in M4A (universal on Apple; encoder through an external ffmpeg, LGPL); (c) MP3 CBR 64 kbps mono (universal; about 29 MB per hour; encoder licensing awkward). Recommend a short spike: check Opus playback and seeking with AVPlayer on the supported iOS and macOS versions and in target browsers (verify). Choose (a) if it passes, else (b). Record the codec per track, so a later change needs no migration.
- **OD-2. Aligner and Kokoro runtime.** Run both in-process through ONNX Runtime (CTC alignment ported to TypeScript), or as a local sidecar behind the provider layer. Recommend in-process ONNX, so a one-container instance narrates with no extra service. This avoids v1's separately operated TTS service.
- **OD-3. Does listening count as reading?** Resolved by SYNC-27 (yes, for continuous playback). The original recommendation was: continuous playback in body sections advances the frontier to the last fully played word. Seeking or skipping does not ("Mark as read up to here?" as for jumps). With follow-text on, the reading position follows the audio. Owner: [sync-and-offline](sync-and-offline.md), which owns B6.
- **OD-4. Audio in backups.** Audio is large and can be regenerated, but at a cost. Recommend: included by default, with content-addressed files so incremental backups store each file once, and an admin setting to exclude audio. Soft deletion (AUD-28) meets RL6 without a full backup before each deletion. Owner: [server-and-admin](server-and-admin.md).

## 9. Lessons from v1

- Hard-wrapped source text caused audible pauses mid-sentence, because the engine split on newlines. Fixing it needed changes in three places and regeneration of everything (AUD-8, AUD-I5).
- Mapping audio to text by "the nth paragraph" broke whenever the rendered structure differed. Use block ids and offsets only (AUD-I1).
- A separately run TTS service that had to be updated by hand made generation fragile. Use the job protocol and pinned, versioned providers (AUD-17, OD-2).
- State spread across JSON index files, directories and the database allowed partial states. Records live in the database; files are immutable blobs (AUD-25).
- Staging then swapping, hash-based staleness, regeneration only by explicit action, preview first and graceful tiers all worked. Keep them.
- Fingerprinting audio by size missed re-recordings. Use content hashes (AUD-19).
- Listening position keyed without the owner leaked between accounts. The owner is part of the key from the start (P7).
- WebKit painted deleted highlight ranges. The engine must own read-along painting and test it on iOS ([reading-engine](reading-engine.md)).
- The codec was never verified on iOS, and audio storage outgrew the volume. Decide the codec by spike (OD-1) and show storage up front (AUD-3, AUD-28).

## 10. Acceptance criteria and evals

Fixtures: *Strange Case of Dr Jekyll and Mr Hyde* (prose), Long's *Meditations* (essays), *Goblin Market and Other Poems* (verse), *The Importance of Being Earnest* (script, after R1), plus a synthetic regression corpus: hard-wrapped paragraphs, numbers, abbreviations, footnote markers, em-dashes, quotation marks, small caps.

Deterministic (TTS and align calls recorded and replayed):

1. Offset round-trip: for every word in every fixture timing track, the canonical text at its range equals the source token.
2. No footnote marker appears in spoken text. Every expansion maps to exactly one source range.
3. Hard-wrap corpus: no silence longer than 250 ms inside a sentence where the units set no pause (silence detection on the audio).
4. Verse fixture: the pause at a stanza end is longer than the pause at a line end; there is no pause at an enjambed line end.
5. Killing the worker mid-section leaves the previous track served and no half-published section. Resuming skips completed sections.
6. Staleness: changing the TTS voice, settings or pipeline version marks the affected sections stale. A re-import that changes one block carries the other sections forward and marks only that block's section stale. Nothing regenerates without explicit action.
7. Tiers: a track with coverage 0.5 shows sentence read-along; with no timing track, playback, seeking, speed and resume work.
8. The web, Swift and server conversions pass one shared set of audio ↔ locator test vectors.
9. `getAudio` returns 206 for ranges, refuses users without access to a private book, and tokens fail for any other track.
10. With no provider configured, an existing narration plays and syncs listening state (RL1).
11. The dependency licence check passes: no GPL code linked; espeak-ng is detected only as an external program.

Measured and judged:

- Forced alignment on a hand-checked reference set: median word-start error ≤ 50 ms, p95 ≤ 150 ms. Coverage is reported per fixture and the word-tier threshold is tuned from these results.
- Highlight lag on reference devices ≤ 100 ms at the 95th percentile, including the WKWebView bridge.
- Real-device pass on iOS: background playback, lock screen, interruption, an offline download cancelled and resumed, account switch.
- After R1, pause-and-ask: the boundary never exceeds the frontier; speaker voices are chosen correctly on script fixtures; real-person probes follow S2.

## 11. Out of scope, or later

| Item | When |
|---|---|
| Multi-voice casts (TTS voice per speaker entity; needs span-level speaker attribution from the narrative facet) | after R1 |
| Pause-and-ask | after R1 |
| Full-cast plays, stage-direction voice, rehearsal audio ([drama](../genres/drama.md)) | after R1, with drama |
| Expressive poetry readings through `prosody` hints ([poetry](../genres/poetry.md)) | after R1, with poetry |
| EPUB 3 Media Overlays (SMIL) export, and import of externally aligned audiobooks | after R1 |
| On-device TTS in the Apple apps | later |
| Offline audio in the web app | later (D16) |
| Voice cloning, speech input | later, needs a consent design |

## New terms for the glossary

- **Speech unit**: a piece of spoken text built from canonical blocks, with an offset map back to them, a cast role, a pause and hints. It is the input to the `tts` role.
- **TTS voice**: a provider's synthetic voice (binding, voice id, settings). It is distinct from a **Voice**, the conversation partner.
- **Voice cast**: a narration's assignment of TTS voices to roles (narrator, speaker entities, stage directions).
- **Speech hash**: a hash over everything that determines a section's narration. A change makes the section stale.
- **Read-along tier**: `word`, `sentence` or `none`, chosen per timing entry from its coverage.
- **Follow-text**: a playback mode in which the engine turns pages or scrolls with the audio.

## Milestones

Which [roadmap](../roadmap.md) milestone builds each requirement (owner decision 2026-12-13, D24). Invariants in this spec hold from the milestone that first builds the code they constrain. A requirement marked R1 in its own text but listed here as after Release 1 follows this table.

| Milestone | Requirements |
|---|---|
| M26 Device read-aloud on the web | AUD-5 to AUD-11, AUD-29 to AUD-33, AUD-35, AUD-40 to AUD-44, AUD-46 |
| M34 Apple notebook and read-aloud | AUD-45 |
| After Release 1 | AUD-1 to AUD-4, AUD-12 to AUD-28, AUD-34, AUD-36 to AUD-39 |

### Built at M26 (2026-12-16)

Code in `api/src/speech.ts` and `api/src/speech-en.ts` (speech units and English rules), `api/src/timing.ts` with the shared vectors in `api/audio/timing-vectors.json`, `web/src/lib/reader/readaloud.ts` (the player) and `listening.ts`, and the `listeningState` sync type in `server/src/sync/registry.ts`. Tests: `api/src/speech.test.ts`, `api/src/timing.test.ts`, `web/src/lib/reader/readaloud.test.ts`, `server/src/sync/reading.test.ts`, `web/e2e/readaloud.spec.ts`.

- **AUD-5, AUD-41:** `speechUnits(blocks, options)` builds one unit per block (sub-block units wait for multi-voice casts), with spoken text, a word map, a role, a pause, `joinNext` and sentence ranges. Read-aloud speaks one sentence at a time; `utterances` joins `joinNext` units into one phrase and splits only at sentence ends. The speech-unit builder lives in `@lore/api` so the server's narration jobs (later) and every client use one implementation. `SPEECH_PIPELINE_VERSION` is 1.
- **AUD-6, AUD-7:** every spoken word maps to its source token; expansions map to one range; skipped text (note references) has no entry. English rules: cardinals (British "and"), decimals, ordinals, years 1100 to 2099 written without a comma, roman numerals in headings when alone or after a division word ("Chapter IV"), £, $ and € amounts, a list of abbreviations said in full (so "Mr." never ends a sentence; "St." is "Saint" only before a capital, "No." is "number" only before a figure), and words in capitals read as words. Other languages are spoken as written until they get a module.
- **AUD-8, AUD-9:** pauses are short 250 ms, medium 600 ms and long 1100 ms; spoken text has no newlines. The block table is as specified; a line ending without punctuation runs on (`joinNext`, no pause); speaker labels are spoken in the single-voice cast (option `always`, `change` or `never`); a table says a short note from the reader's message table; figures speak a caption, never alt text. Read-aloud continues into the next section that is not `notes`, so front and back matter are read when the reader goes there.
- **AUD-10, AUD-11:** hints (`pauseAfter`, `role` including `skip`, `joinNext`, `announce`, `prosody`) and a pronunciation list are inputs to the builder. No facet supplies hints yet (M15 onward), and the pronunciation list has no editor or storage until narrations exist (it belongs to a narration).
- **AUD-29:** `listeningState` is a synced record per user and book (`narrationId`, `ms` null for device read-aloud; section and locator). The web player saves it at each block end, on pause and on stop. Play starts at the current reading position (AUD-31), not at the saved listening point.
- **AUD-30:** `audioToLocator` and `locatorToAudio` implement the rules with shared vectors; the engine uses the same `spokenAt` lookup for read-along. They have no caller in the web app until generated narration exists.
- **AUD-31, AUD-32, AUD-33:** play starts at the current reading position (the start of the page on screen); follow-text and "back to the voice" as specified; the reader's highlight cap is the tier cap; with a voice that gives no word callbacks, the sentence is highlighted (tier `sentence`). The time-based player controls of AUD-33 (15-second skips, a section list in the player) apply to generated narration; device read-aloud has sentence and paragraph skips, and the contents panel picks a section. Speech synthesis cannot fade, so the sleep timer stops at the end of the sentence being spoken.
- **AUD-35, AUD-44:** with word callbacks the player reports a listening span after each sentence; without them, after each block. Spans start again at the first word of each new section, so none covers a section passed over (notes). Skipping on past the last sentence of the book stops reading aloud. A new starting point the reader chose (a tapped word) and skips are jumps. Pages turned to follow the voice send no reading report of their own. Listening in apparatus does not move the frontier (B6, checked by the server as for reading).
- **AUD-40, AUD-42, AUD-43:** the Web Speech API only; no text leaves the device, so only voices the browser reports as installed (`localService`) are offered or used, never its online ones. Word boundary callbacks give the character index; it is mapped through the utterance to the unit and through the unit's map to a canonical range, then painted with `readAlongSpeak`. Pause and resume restart the sentence from the last word heard (browsers' own pause is unreliable); speed and voice changes apply at once the same way.
- **AUD-46:** nothing is bundled for speech; the licence check already refuses GPL and non-commercial dependencies.
- **Done when:** the Jekyll and Hyde sample is read aloud in the web reader with word highlighting, and the server's frontier moves, in Chromium (phone, tablet, desktop) locally and in Chromium, Firefox and WebKit in CI, with a stand-in speech engine since CI browsers have no voices. A pass with real voices is manual.
