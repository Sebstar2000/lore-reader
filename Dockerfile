# SPDX-License-Identifier: AGPL-3.0-only
# The Lore Reader image (SRV-1, SRV-2): one container, one data volume at /data, one HTTP port.
# Runs as the non-root `node` user, works with a read-only root filesystem, and holds no dev sources,
# compilers, package managers or test fixtures. Node runs the TypeScript sources directly.
#
#   docker build --build-arg SOURCE_REVISION=$(git rev-parse HEAD) -t lore-reader .
#   (the revision is the source every page links to, WEB-4; without it the link names the repository only)
#   docker run -d --name lore -p 127.0.0.1:3000:3000 -v lore-data:/data \
#     -e LORE_PUBLIC_URL=https://lore.example.org lore-reader
ARG NODE_IMAGE=node:26-bookworm-slim@sha256:4a5807762790d6e489c993634938788d597859e636be4c5219f4f3690119ba2f

# Dependencies are pure JavaScript, so they install on the build machine's platform for every target.
FROM --platform=$BUILDPLATFORM ${NODE_IMAGE} AS deps
WORKDIR /src
# Builds behind a TLS-inspecting proxy can pass its CA: --secret id=ca,src=/path/to/ca.crt
RUN --mount=type=secret,id=ca,required=false \
  if [ -f /run/secrets/ca ]; then export NODE_EXTRA_CA_CERTS=/run/secrets/ca; fi \
  && npm install --global --no-fund --no-audit pnpm@12.29.0
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY server/package.json server/
COPY api/package.json api/
COPY web/package.json web/
COPY engine/package.json engine/
COPY evals/package.json evals/
RUN --mount=type=secret,id=ca,required=false \
  if [ -f /run/secrets/ca ]; then export NODE_EXTRA_CA_CERTS=/run/secrets/ca; fi \
  && pnpm install --frozen-lockfile --prod --filter @lore/server

# The web app is built here and only its output is shipped: the SvelteKit build bundles everything it
# needs, so the image holds no web sources or build tools (SRV-2).
FROM deps AS web
RUN --mount=type=secret,id=ca,required=false \
  if [ -f /run/secrets/ca ]; then export NODE_EXTRA_CA_CERTS=/run/secrets/ca; fi \
  && pnpm install --frozen-lockfile --filter "@lore/web..."
COPY tsconfig.base.json ./
# The reader bundles the engine (and its API types) and the reading fonts into the web build.
COPY api ./api
COPY engine ./engine
COPY web ./web
RUN pnpm --filter @lore/web build

# An optional local copy of models/, so a build that already has the model need not download it again:
# --build-context model-cache=models (CI passes its cached copy). Empty by default.
FROM scratch AS model-cache

# The bundled embedding model (AI-10), downloaded at its pinned revision and checked against its pinned
# checksums. A copy from model-cache is checked against the same checksums and used only if every file
# matches. Nothing downloads a model at runtime.
FROM --platform=$BUILDPLATFORM ${NODE_IMAGE} AS models
WORKDIR /src
COPY tools/models/fetch.ts tools/models/
COPY server/src/ai/embed/model.json server/src/ai/embed/
RUN --mount=type=bind,from=model-cache,target=/model-cache \
  --mount=type=secret,id=ca,required=false \
  if [ -f /run/secrets/ca ]; then export NODE_EXTRA_CA_CERTS=/run/secrets/ca; fi \
  && mkdir models && cp -R /model-cache/. models/ \
  && node tools/models/fetch.ts

FROM ${NODE_IMAGE}
# The source revision this image is built from, for the source code link on every page (WEB-4).
ARG SOURCE_REVISION
ENV LORE_SOURCE__REVISION=${SOURCE_REVISION}
ENV NODE_ENV=production
# Package managers are not needed to run, and are not shipped.
RUN rm -rf /usr/local/lib/node_modules /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack /opt/yarn* \
  && mkdir -p /data && chown node:node /data
WORKDIR /app
COPY LICENSE LICENSING.md ./
COPY --from=deps /src/node_modules ./node_modules
COPY --from=deps /src/server/node_modules ./server/node_modules
# ONNX Runtime's WebAssembly build ships every browser variant; Node needs only its own three files.
RUN find /app/node_modules/.pnpm -path '*/onnxruntime-web/dist/*' -type f \
    ! -name 'ort.node.min.mjs' ! -name 'ort-wasm-simd-threaded.mjs' ! -name 'ort-wasm-simd-threaded.wasm' -delete
COPY --from=models /src/models ./models
COPY server/package.json server/LICENSE ./server/
COPY server/src ./server/src
# Persona templates as data (CONV-3, CONV-D5).
COPY server/prompts ./server/prompts
COPY --from=web /src/web/build ./web/build
COPY web/package.json web/LICENSE ./web/
# The server imports the shared canonical-text types and helpers from the API package (MPL-2.0).
COPY api/package.json api/LICENSE ./api/
COPY api/src ./api/src
# The bundled public-domain sample book offered at setup (WEB-9, SRV-16); library/samples.ts lists it.
COPY fixtures/manifest.json fixtures/LICENSE ./fixtures/
COPY fixtures/books/stevenson-jekyll-hyde ./fixtures/books/stevenson-jekyll-hyde
USER node
VOLUME ["/data"]
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --start-interval=1s --retries=3 \
  CMD ["node", "/app/server/src/cli.ts", "healthcheck"]
ENTRYPOINT ["node", "/app/server/src/cli.ts"]
CMD ["serve"]
