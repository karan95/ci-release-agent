#!/usr/bin/env bash
# Registers the compose gitlab-runner with a GitLab project (CON-03). Token from .env (GITLAB_RUNNER_TOKEN, glrt-...).
set -euo pipefail
cd "$(dirname "$0")/.."
[ -f .env ] && set -a && . ./.env && set +a
: "${GITLAB_RUNNER_TOKEN:?set GITLAB_RUNNER_TOKEN in .env}"
GITLAB_URL="${GITLAB_URL:-https://gitlab.com}"
docker compose exec -T gitlab-runner gitlab-runner register --non-interactive \
  --url "$GITLAB_URL" \
  --token "$GITLAB_RUNNER_TOKEN" \
  --executor docker \
  --docker-image node:26-bookworm-slim \
  --docker-network-mode cra-net \
  --docker-pull-policy if-not-present \
  --docker-privileged=false \
  --description "cra-local-docker"
# Parallel jobs on this machine (the optimised pipeline fans out). ~1 GB RAM per job: give Docker >= 1 GB x concurrent.
docker compose exec -T gitlab-runner sh -c "sed -i 's/^concurrent = .*/concurrent = 12/' /etc/gitlab-runner/config.toml"
# Ask GitLab for jobs in parallel; with request_concurrency=1, jobs wait up to the long-poll timeout (counts as queue time).
docker compose exec -T gitlab-runner sh -c "grep -q request_concurrency /etc/gitlab-runner/config.toml || sed -i 's/^  name = \(.*\)/  name = \1\n  request_concurrency = 4/' /etc/gitlab-runner/config.toml"
docker compose restart gitlab-runner
echo "runner registered; tags/concurrency are set on the GitLab runner page (tag: acme-local)"
