# D16: Web app is online-only in the first release

Status: **confirmed by the owner** (part of D9, previous decision 6).

The web app needs a connection; offline reading, annotations and listening live in the Apple apps. The old app's service-worker offline mode cost a large share of its effort and produced identity and cache bugs. The sync protocol is client-agnostic, so a web offline mode can be added later without server changes.
