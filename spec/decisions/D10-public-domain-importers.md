# D10: Public-domain importers

Status: **confirmed by the owner**.

## Decision
Optional, admin-enabled importers for public-domain sources (for example Standard Ebooks and Project Gutenberg), in the first public release. They use each source's sanctioned feeds, catalogs or bulk downloads (never live crawling), rate-limit requests, identify themselves with a generic client name, cache results, strip source boilerplate and trademarks where the source's terms require it, and label each book "public domain in the US; check your country" with its source. Invariant C3.

## Amendment (2026-12-13, owner answers to the review)
Upload is open to every user. Release 1 ships a Project Gutenberg importer done carefully (offline catalogue, official mirror, no works distributed by permission). Other free ebook sources are added through the same adapter interface where their terms allow automated access; Standard Ebooks restricts its feeds and bulk downloads, so its adapter needs a patron's credentials or individual downloads within its terms (verify).
