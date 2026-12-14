#!/usr/bin/env bash
# Replay the 20-MR typical mix against acme-ui main in waves (realistic concurrency), wait for each wave.
# Usage (from ci-release-agent/): tools/replay-waves.sh <tag> <first-mr-iid> [wave-size]
set -euo pipefail
TAG=$1; FIRST=$2; WAVE=${3:-5}
cd "$(dirname "$0")/.."
. ./.env
GL_PROJECT="${GL_PROJECT:-your-group/acme-ui}"; API="https://gitlab.com/api/v4/projects/${GL_PROJECT//\//%2F}"
mr_done() { # $1 = iid → 0 if its latest pipeline finished
  st=$(curl -s -H "PRIVATE-TOKEN: $GITLAB_API_TOKEN" "$API/merge_requests/$1/pipelines?per_page=1" | python3 -c "import json,sys;d=json.load(sys.stdin);print(d[0]['status'] if d else 'none')")
  [[ "$st" =~ ^(success|failed|canceled|skipped)$ ]]
}
for start in $(seq 1 "$WAVE" 20); do
  idx=$(seq -s, "$start" $((start + WAVE - 1)))
  (cd examples/acme-ui && git checkout -q main && LEFTHOOK=0 node ../../tools/replay-mrs.ts --count 20 --tag "$TAG" --only "$idx" --push >/dev/null 2>&1; git checkout -q main)
  echo "$(date +%H:%M:%S) wave $idx pushed"
  sleep 30
  for n in $(seq "$start" $((start + WAVE - 1))); do
    iid=$((FIRST + n - 1))
    for _ in $(seq 1 120); do mr_done "$iid" && break; sleep 15; done
  done
  echo "$(date +%H:%M:%S) wave $idx finished"
done
echo "replay $TAG done: MRs !$FIRST..!$((FIRST + 19))"
