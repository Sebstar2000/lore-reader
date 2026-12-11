# TTS landscape for Lore Reader

Phase 2 landscape report (Sonnet subagent). Date: 2026-12-11.

## Summary and recommendation

- Define a `TtsProvider` interface that returns audio plus an optional word-timing track, and a separate `Aligner` interface that produces word timings from any audio plus the source text. Providers that emit timings natively skip the aligner.
- Default local engine: Kokoro-82M (Apache-2.0 code and weights), run through kokoro-onnx (MIT) or kokoro-js (CPU/WASM capable). It is small, permissive and fine for AGPL server plus MPL clients plus later commercial dual-licensing.
- Default aligner: ctc-forced-aligner (BSD-2-Clause code). Check the licence of the alignment model weights before shipping them. MMS-family weights are, I believe, CC-BY-NC (unverified), so prefer wav2vec2 or another permissive checkpoint.
- Hosted: ElevenLabs (timings plus dialogue), Azure, Polly and Google natively give timing in some form; OpenAI TTS does not (unverified). Users supply keys.
- Do not bundle or depend on Voice Studio. It is AGPL app code with weights of mixed or non-commercial terms, and it has no documented TTS-as-a-service API (only an MCP tool and ASR endpoints).
- Avoid as defaults: XTTS-v2, F5-TTS weights, Fish Speech and OmniVoice (non-commercial or revenue-limited). All can still be optional user-installed providers, because the user takes on their own licence.

## Voice Studio (verified findings)

Source: repository README, LICENSE, docs (fetched via raw.githubusercontent.com; the GitHub API was not reachable).

- Licence: app is AGPL-3.0 (LICENSE file is the AGPL-3.0 text). It also sells a closed-source "Pro" build with a commercial licence, and its contributing guide requires a CLA. Confirmed.
- Models: the README says neither licence covers model weights. The default engine (OmniVoice, k2-fsa) has Apache-2.0 code but CC-BY-NC weights, so the default is non-commercial. Its own licence inventory (63 model repos) states that no record currently has `commercial_use: true`; `false` means either known non-commercial or "unreviewed". OmniVoice-GGUF (CC BY-NC 4.0), NLLB (CC BY-NC 4.0) and Llama-OuteTTS carry non-commercial terms. Kyutai Pocket TTS is listed as CC BY 4.0 from an API report while the card returned 401. Claim "bundled models not cleared for commercial use" is confirmed as stated, with the nuance that the project itself declares this "unreviewed", not "forbidden", for most.
- Engine catalogue (names only; licences per model not individually checked): OmniVoice, CosyVoice 3, KittenTTS, MLX-Audio, VoxCPM2, MOSS-TTS, GPT-SoVITS, sherpa-onnx, IndexTTS, supertonic3, dots.tts, Pocket TTS and others.
- TTS API: the docs I read describe a local HTTP/WebSocket speech platform whose documented endpoints are OpenAI-style transcription (`/v1/audio/transcriptions`, streaming variant) and a capabilities document. Speech generation is documented as an MCP tool (`generate_speech`, `clone_voice`, `design_voice`). I found no documented REST TTS endpoint or word-timing output. Claim "no documented TTS API" is largely confirmed (only MCP). Transcription defaults to WhisperX.
- Verdict: a desktop app, not a library. Not suitable as a dependency; at most, a user could run it as an external service, but the interface is unstable. Note also the AGPL means copying code into Lore forces AGPL on that code (compatible with the server, not with MPL clients).

## Kokoro

- Licence: code (hexgrad/kokoro) Apache-2.0 (LICENSE verified). Weights Apache-2.0 per model card (via search, unverified directly; Hugging Face was blocked). kokoro-onnx is MIT and states the model is Apache-2.0 (verified). 
- Caveat: phonemisation uses espeak-ng (GPLv3) as a fallback for out-of-vocabulary English and some non-English languages. The upstream README installs it as a system dependency. Run it as a separate process or use the misaki G2P path to avoid linking GPL code into MPL clients (needs legal review).
- Size and speed: 82M parameters. kokoro-onnx claims CPU support and "near real-time on macOS M1" (README, verified); typical x86 CPU performance is several times real-time for short chunks (unverified, widely reported).
- Voices and languages: dozens of preset voices (American and British English, plus Japanese, Mandarin, Spanish, French, Hindi, Italian, Portuguese); exact list is in VOICES.md on Hugging Face (not read). Preset voices only; no zero-shot cloning. Voices can be blended by mixing style vectors (unverified detail).
- Word timestamps: the Python package exposes per-token timestamps for English, derived from predicted durations (via its token objects; one third-party host says English only; unverified in primary docs). kokoro-onnx and kokoro-js do not document timestamps (kokoro-js README mentions none). Plan: use native token timings in Python if available, else the aligner.
- JS/ONNX: kokoro-js runs in browser (WASM or WebGPU) or Node with q8/fp32 dtypes (verified from README). Good for clients that want fully offline narration.
- Suitability: best default for narration and poetry-neutral reading. Weakness: limited expressiveness and no emotion control, so poetry and character voices are only approximated with voice choice and speed.

## Other local TTS

Licence data for code is from fetched LICENSE files; weights data is mostly from search results (unverified) because Hugging Face was blocked.

| Name | Code licence | Weights licence | Commercial OK? | Multi-voice / cloning / expressiveness | Word timing | Hardware |
|---|---|---|---|---|---|---|
| Kokoro-82M | Apache-2.0 | Apache-2.0 | Yes | Presets only | Token timings (English, Python) | CPU fine |
| Piper (original rhasspy) | MIT (unverified; repo moved) | Per-voice, often CC0/CC-BY/MIT, check each | Mostly, per voice | Multi-speaker voices exist; no cloning | None native (phoneme IDs available in ONNX) | CPU, Raspberry Pi |
| Piper 1.x (OHF-Voice/piper1-gpl) | GPL-3.0 (verified) | Per-voice | Code GPL-3.0 conflicts with MPL embedding; run as a subprocess | Same | None | CPU |
| Coqui XTTS-v2 | MPL-2.0 (idiap fork; unverified) | CPML (non-commercial); Coqui shut down in 2024 | No | Cloning, 17 languages | None | GPU preferred |
| F5-TTS | MIT (verified) | CC-BY-NC (reported) | No (weights) | Cloning | None | GPU |
| StyleTTS2 | MIT (verified) | Pretrained weights ask users to disclose synthetic speech (unverified) | Likely yes | Style reference; LibriTTS multi-speaker | None | GPU or fast CPU |
| Parler-TTS | Apache-2.0 (verified) | Apache-2.0 (unverified) | Yes | Described-voice control by text prompt | None | GPU |
| Sesame CSM-1B | Apache-2.0 (verified) | Apache-2.0 (unverified) | Yes | Conversational, multi-turn context, voice prompting | None | GPU |
| Dia (Nari Labs) | Apache-2.0 (verified) | Apache-2.0 (unverified) | Yes | Multi-speaker dialogue tags, non-verbal sounds | None | GPU, about 10GB (unverified) |
| Orpheus (Canopy) | Apache-2.0 (verified) | Apache-2.0 (reported) | Yes | Emotion tags, fixed voices; finetune for cloning | None | GPU, 3B Llama-based |
| Chatterbox (Resemble) | MIT (verified) | MIT (reported) | Yes | Cloning, exaggeration control; includes watermark | None | GPU; slower on CPU |
| Zonos | Apache-2.0 (verified) | Apache-2.0 (unverified) | Yes | Cloning, emotion and speed conditioning | None | GPU |
| MeloTTS | MIT (verified) | MIT (unverified) | Yes | Few voices per language; no cloning | None | CPU real-time |
| Fish Speech | Fish Audio Community Licence (verified) | Same | Only below a revenue threshold; otherwise separate agreement | Cloning, emotion tags | None | GPU |
| Kyutai TTS 1.6B (en/fr) | Check repo (delayed-streams-modeling licence not found by my fetch) | CC-BY 4.0 per model card (sources conflict) | Likely yes with attribution | Streaming, voice via embeddings repo | Reportedly emits word timestamps (my recollection; unverified) | GPU |
| Kyutai Pocket TTS | MIT (verified) | CC-BY 4.0 (via Voice Studio notes) | Yes with attribution | Cloning | None | CPU, very small |

- Apple AVSpeechSynthesizer: on-device, free, no cloning for third parties; Personal Voice exists with user authorisation (unverified detail). Word boundaries via `willSpeakRangeOfSpeechString` delegate callback (my recollection; not checked). Useful only inside an iOS/macOS client, and cannot render to a file for the server in all cases.
- Newer 2025-2026 releases I could not verify one by one: the Voice Studio catalogue lists CosyVoice 3, IndexTTS 2.5, VoxCPM2 and MOSS-TTS; a Raon-OpenTTS paper (2026) also surfaced. Treat all as unevaluated.

## Hosted APIs and word timing

I could not reach vendor docs (all blocked by network settings), so everything below is from memory and marked unverified.

| Provider | Native word timing? | Notes (all unverified) |
|---|---|---|
| ElevenLabs | Yes, via the "with timestamps" endpoint: character-level alignment, from which words are derived | Text-to-dialogue endpoint takes multiple voices in one call; confirm it returns alignment |
| OpenAI TTS | No | Returns audio only; needs forced alignment. Limited voices; instructions for tone on newer models |
| Google Cloud TTS | Partial: SSML `<mark>` tags return timepoints (v1beta1) | Needs a mark inserted before each word; Studio and Chirp voices may not support it |
| Azure Speech | Yes: WordBoundary events with offsets | Neural voices, SSML styles, multiple voices per SSML document |
| Amazon Polly | Yes: speech marks (word, sentence, viseme, ssml) as JSON | Standard and neural engines; separate request for marks |

Design consequence: the interface returns `words: [{text, startMs, endMs, charStart, charEnd}] | null`. If null, run the aligner.

## Forced alignment

| Tool | Code licence | Notes |
|---|---|---|
| WhisperX | BSD-2-Clause (verified) | Whisper transcription plus wav2vec2 alignment; heavy (PyTorch), uses ASR so text can drift |
| ctc-forced-aligner | BSD-2-Clause (verified) | Aligns given text; supports wav2vec2, HuBERT, MMS models; model weights have their own licences (MMS weights: check, reportedly CC-BY-NC) |
| torchaudio forced_align | BSD-2-Clause (verified for torchaudio repo) | Low-level CTC primitive; bring your own model |
| Montreal Forced Aligner | MIT (verified) | Accurate, Kaldi-based, needs pronunciation dictionaries and acoustic models (their licences vary); heavier setup |
| aeneas | AGPL-3.0 (verified) | DTW against synthesised audio; coarse, AGPL fits the server only if run there; avoid in clients |

Recommendation: ctc-forced-aligner or torchaudio with a permissive English wav2vec2 model; fall back to coarse sentence timing when alignment fails.

## Multi-voice plays and expressive poetry: what's feasible

- Plays: parse speaker labels, map each character to a voice, synthesise per line, concatenate with pauses, and keep per-line timings so word timing offsets stack. Works today with Kokoro (distinct preset voices, blends), any hosted API, and Piper multi-speaker models. Dialogue-native models (Dia, ElevenLabs dialogue) give more natural turn-taking but are GPU or hosted.
- Character voices: preset voice assignment is feasible and robust; cloning is possible only with permissively licensed engines (Chatterbox, Zonos) and needs consent handling.
- Poetry: line breaks and pauses can be controlled by chunking at line ends and inserting silence; real expressiveness (emphasis, emotion) needs SSML styles (Azure, Google) or tag-driven models (Orpheus, Dia, ElevenLabs). Kokoro will sound neutral. Keep expression as an optional hint layer that unsupported providers ignore.
- Word-level read-along over multi-segment output is straightforward if each segment keeps its own timings and offsets.

## Unverified items

- Hosted API features (all five vendors), Apple callback names and Personal Voice rules.
- Kokoro weights licence from the model card directly, voice list, CPU speed numbers, timestamp API details, and the kokoro-js timestamp support.
- Weights licences for Piper voices, StyleTTS2, Parler, CSM, Dia, Orpheus, Chatterbox, Zonos, MeloTTS, Kyutai (secondary sources only, HF blocked).
- The Fish Audio revenue threshold figure (read only the structure of the licence).
- Kyutai repo code licence and its word-timestamp support; MMS weights licence; original Piper repo licence (fetch failed; repo relocated).
- Voice Studio per-model licences beyond the four non-commercial ones named.

## Sources

- https://github.com/debpalash/VoiceStudio (README, LICENSE, docs/feature-catalog.md, docs/licensing/model-inventory.md, docs/model-credits.md, docs/mcp.md, docs/speech-platform.md; raw.githubusercontent.com)
- https://github.com/hexgrad/kokoro and https://github.com/hexgrad/kokoro/blob/main/kokoro.js/README.md
- https://github.com/thewh1teagle/kokoro-onnx
- https://huggingface.co/hexgrad/Kokoro-82M (via search only)
- https://replicate.com/siegerts/kokoro-tts-82m (third-party timestamps note)
- https://github.com/OHF-Voice/piper1-gpl, https://github.com/SWivid/F5-TTS, https://github.com/yl4579/StyleTTS2, https://github.com/huggingface/parler-tts, https://github.com/SesameAILabs/csm, https://github.com/nari-labs/dia, https://github.com/canopyai/Orpheus-TTS, https://github.com/resemble-ai/chatterbox, https://github.com/Zyphra/Zonos, https://github.com/myshell-ai/MeloTTS, https://github.com/fishaudio/fish-speech, https://github.com/kyutai-labs/pocket-tts
- https://huggingface.co/kyutai/tts-1.6b-en_fr (via search only)
- https://www.cekura.ai/blogs/open-source-tts, https://www.cartesia.ai/learn/open-source-tts (search summaries only; direct fetch blocked)
- https://github.com/m-bain/whisperX, https://github.com/MahmoudAshraf97/ctc-forced-aligner, https://github.com/MontrealCorpusTools/Montreal-Forced-Aligner, https://github.com/readbeyond/aeneas, https://github.com/pytorch/audio
- https://pypi.org/project/aeneas-ng/ (aeneas AGPL)
