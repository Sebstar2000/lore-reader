# D08: Accounts and sign-in

Status: **confirmed by the owner**.

## Decision
Local accounts created by the admin through invite links, signing in with a passkey or password; optional OIDC single sign-on for households and schools that run an identity provider. First-run setup creates the first admin in the web UI. Roles: `admin`, `member` (`supervised` reserved for a later school edition). No third-party sign-in is required.

## Amendment (2026-12-13, after the independent review)
- **Username.** Every user has a `username` (unique, case-insensitive), chosen at first-run setup or when accepting an invite. Password sign-in is by username. Email stays optional; when present it is unique and, with OIDC, may match an account only on a verified email claim.
- **Supervised.** The `supervised` role is no longer only reserved for a school edition: its data shapes exist from the first schema and it is built soon after the first running web version (D20).
- Whether OIDC stays in the first release is part of the release scope question still open with the owner.

## Amendment 2 (2026-12-13, owner answers to the review)
- Local accounts sign in with **username or email** plus a password, secured as SRV-20 to SRV-24 require (memory-hard hashing, rate limits, session hygiene). Passkeys stay in the first release.
- **OIDC moves after the first release.** Google sign-in is the first provider to add, optional, when it comes.
