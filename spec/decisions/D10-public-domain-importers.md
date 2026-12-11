# D10: Public-domain importers

Status: **confirmed by the owner**.

## Decision
Optional, admin-enabled importers for public-domain sources (for example Standard Ebooks and Project Gutenberg), in the first public release. They use each source's sanctioned feeds, catalogs or bulk downloads (never live crawling), rate-limit requests, identify themselves with a generic client name, cache results, strip source boilerplate and trademarks where the source's terms require it, and label each book "public domain in the US; check your country" with its source. Invariant C3.
