# D05: Licences and contributions

Status: **confirmed by the owner** (keeps previous decision 4).

## Decision
- Server, web app and evals: AGPL-3.0.
- Native apps, reading engine and API description: MPL-2.0 (compatible with App Store distribution).
- Contributions under a lightweight contributor licence agreement, so non-AGPL licences can be offered to schools later.

## Trade-offs
A CLA deters some contributors. Relicensing only works if every dependency is permissive: GPL code must never be linked into the server, web app or engine. Calibre, Pandoc and espeak-ng may only be optional external programs the admin installs. Model weights with non-commercial or non-OSI terms are never bundled; users may configure them themselves.

## Consequences
The bootstrap milestone adds licence files per directory, a CLA process, and a dependency licence check in CI.

## Amendment (2026-12-13, after the independent review)
- **The CLA is kept.** The owner intends to sell non-AGPL licences to schools, and possibly to host instances for them; a DCO would not allow that.
- **Grantee.** Contributions are licensed to the project's copyright holder, today the owner as an individual, with the right to assign to a company the owner solely owns. The CLA text names the holder when the bootstrap milestone adds it.
- **Speech components.** Both previously recommended local speech runtimes pull a GPL phonemiser in-process, and the named aligner's default weights are non-commercial. Neither may be bundled. Device read-aloud comes first (D18); any later bundled speech or alignment component must be permissive in code, weights and transitive dependencies.
- Because much of the code will be written with AI assistance, each change records human review; take legal advice before selling a licence (review 4.6).
