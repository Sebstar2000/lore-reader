# D24: Release 1 scope and stages

Status: **confirmed by the owner** for the stages and the items marked "owner"; the items marked "default" follow the review's recommendation because the owner's answers did not cover them, and can be changed (2026-12-13).

## Decision
Release 1 is reached in three stages, each about one session per milestone ([roadmap](../roadmap.md)):

1. **Web alpha** (owner): server, EPUB import, web reader, book and character voices, highlights and notes; plus backups from the start (owner), reading passes and the activity log (owner), "Where was I?", "Explain this" and hidden unreached chapter titles (owner).
2. **Household beta** (owner), on the web: Gutenberg importer (owner), philosophy and the author voice, collections, the notebook, reader excellence, device read-aloud (D18), supervised accounts (D20), passkeys and admin completeness.
3. **Apple** (owner): iPhone and iPad, then Mac; then Release 1 hardening and the App Store.

**After Release 1:**
- by the owner's answers: Google sign-in (OIDC); sealed predictions, quiz me, highlight resurfacing, highlight import, Markdown export; annotation sharing; a group boundary for reading together; generated narration; true crime "then and now" (dropped for now);
- by default, from the review's cut table: text PDF import, the remote worker, book packages, compare two books, practice cards, AI drafts, ensembles, the generated-items store, cross-book identity suggestions, multi-account apps (one account per device in Release 1), the explorer view framework (two cards built directly).

## Consequences
[product.md](../foundation/product.md) and the roadmap are rewritten to these stages. Every area spec carries a milestone table tagging its requirements. The "default" items are listed in [open-decisions](../review/open-decisions.md) part B so the owner can pull any of them back in.
