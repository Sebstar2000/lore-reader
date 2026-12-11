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
