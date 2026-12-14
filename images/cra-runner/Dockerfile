# ADR-0019 level A: pre-baked CI image. Node + Playwright browsers (base) + pnpm + cra CLI.
# Build: pnpm image   (tag cra-runner:<cra version>; the runner uses pull_policy if-not-present)
FROM mcr.microsoft.com/playwright:v1.65.1-noble

ENV DO_NOT_TRACK=1 NX_NO_CLOUD=true NX_DAEMON=false TURBO_TELEMETRY_DISABLED=1 \
    PNPM_HOME=/opt/pnpm PATH=/opt/pnpm:$PATH
RUN npm install -g pnpm@11.28.5 --silent && pnpm --version \
 && (command -v git >/dev/null || (apt-get update -qq && apt-get install -y -qq git && rm -rf /var/lib/apt/lists/*))

WORKDIR /opt/cra
COPY package.json pnpm-workspace.yaml pnpm-lock.yaml ./
COPY packages/cra/package.json packages/cra/
RUN pnpm install --frozen-lockfile --prod --filter @cra/cli
COPY packages/cra/src packages/cra/src
RUN printf '#!/bin/sh\nexec node /opt/cra/packages/cra/src/cli.ts "$@"\n' > /usr/local/bin/cra && chmod +x /usr/local/bin/cra

WORKDIR /builds
LABEL org.opencontainers.image.title="cra-runner" org.opencontainers.image.version="1.5.0"
