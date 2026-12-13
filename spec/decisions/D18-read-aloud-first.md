# D18: Device read-aloud first; generated narration later

Status: **confirmed by the owner** (2026-12-13, answering the independent review, question 2).

## Context
The first release specified generated narration with forced alignment. The review found that both recommended local speech runtimes pull a GPL phonemiser in-process, no permissively licensed alignment model was named, and generated narration is a large body of work.

## Decision
- The first audio feature is **read-aloud with the device's own speech voices** and word highlighting from the platform's speech callbacks, in the web app and the Apple apps ([audio](../areas/audio.md) section 4.0).
- **Generated narration** (a choice of voices, audiobook-style output, of the kind open voice-studio projects offer) is a future upgrade. The existing audio spec is kept as its design.
- Any bundled speech or alignment component, now or later, must be permissively licensed in its code, weights and transitive dependencies, phonemisers included. GPL or non-commercial components run only as separate processes an admin installs (D05).

## Consequences
No speech provider, model download or audio storage is needed for the first release. Read-aloud reuses speech units and the read-along decoration, so generated narration later adds a source of timings, not a second pipeline. Listening advances the frontier by the block being spoken (SYNC-27).

## Amendment (2026-12-13, D25)
Generated narration returns (roadmap M50) when a permissively licensed voice and aligner have been verified.
