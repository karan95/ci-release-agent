#!/usr/bin/env bash
# ADR-0025 decision 4: prove the merge-train path once, on a real GitLab merge train (Premium/Ultimate or trial).
# Opens 8 MRs from acme-ui main and adds each to the merge train through the API (POST /merge_trains/merge_requests/:iid,
# when_pipeline_succeeds=true), using GITLAB_TRAIN_TOKEN (Maintainer rights) from .env.
# Lesson from run t1: auto-merge set by the push option `merge_request.merge_when_pipeline_succeeds` merged MRs
# straight to main and skipped the train, even with "allow skipping the train" off. Always add to the train explicitly.
# Two of them conflict only semantically: each passes alone, but together the TypeScript breaks.
#   A renames the exported format function in libs/utils-format and updates its callers.
#   B adds libs/i18n/src/sample.ts, which still calls the old name.
# Whichever of A / B joins the train second fails in its car (main + the car ahead + itself) and is removed; main stays green.
# Usage (from ci-release-agent/): [ONLY="3 4"] tools/train-evidence.sh <tag>
# Hooks are off for the pushes: the MRs must arrive within seconds so they share one train.
set -euo pipefail
TAG=${1:-train}
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
set -a; . "$ROOT/.env"; set +a
: "${GITLAB_TRAIN_TOKEN:?GITLAB_TRAIN_TOKEN (Maintainer, api) missing in .env}"
GL_PROJECT="${GL_PROJECT:-your-group/acme-ui}"; API="${GITLAB_URL:-https://gitlab.com}/api/v4/projects/${GL_PROJECT//\//%2F}"
cd "$ROOT/examples/acme-ui"
git checkout -q main && git pull -q --ff-only
[ -z "$(git status --porcelain)" ] || { echo "acme-ui working tree not clean"; exit 1; }

push() { # $1 branch, $2 title
  LEFTHOOK=0 git push -q -f origin "$1:$1" -o merge_request.create -o merge_request.target=main \
    -o "merge_request.title=$2" -o merge_request.label=train-evidence
  local iid=""
  for _ in $(seq 1 20); do
    iid=$(curl -s -H "PRIVATE-TOKEN: $GITLAB_TRAIN_TOKEN" "$API/merge_requests?source_branch=$1&state=opened" | python3 -c "import json,sys;d=json.load(sys.stdin);print(d[0]['iid'] if d else '')")
    [ -n "$iid" ] && break; sleep 2
  done
  local r; r=$(curl -s -o /dev/null -w '%{http_code}' -X POST -H "PRIVATE-TOKEN: $GITLAB_TRAIN_TOKEN" "$API/merge_trains/merge_requests/$iid?when_pipeline_succeeds=true")
  echo "$(date +%H:%M:%S) pushed $1 → !$iid, add to train: HTTP $r"
}
mr() { # $1 n, $2 kind, $3 description, then a function that edits files
  local n=$1 kind=$2 desc=$3; shift 3
  if [ -n "${ONLY:-}" ] && [[ " $ONLY " != *" $n "* ]]; then return 0; fi # ONLY="3 4 5" re-runs a subset
  local b="train/${TAG}-$(printf %02d "$n")-${kind}"
  git checkout -q -B "$b" main
  "$@"
  git add -A && LEFTHOOK=0 git commit -q -m "train(${kind}): ${desc} [${TAG} #${n}]"
  push "$b" "train ${TAG} #${n}: ${kind} ${desc}"
  git checkout -q main
}
touch_ts() { # name includes the run tag: a constant from an earlier run may already be on main
  local id; id="TRAIN_$(echo "$TAG" | tr -cd '[:alnum:]' | tr '[:lower:]' '[:upper:]')_$2"
  printf '\nexport const %s = %s;\n' "$id" "$2" >> "$1/src/index.ts"
}
leaf_checkout() { touch_ts apps/checkout 1; }
OLD=$(grep -o 'export function [A-Za-z]*' libs/utils-format/src/index.ts | awk '{print $3}')
NEW="format$(echo "$TAG" | tr -cd '[:alnum:]' | tr '[:lower:]' '[:upper:]')"
rename_a() {
  for f in libs/utils-format/src/index.ts libs/utils-format/src/index.test.ts libs/i18n/src/index.ts libs/feature-admin-tables/src/index.ts; do sed -i '' "s/[[:<:]]$OLD[[:>:]]/$NEW/g" "$f"; done
}
uses_old_b() { printf "import { %s } from '@acme/utils-format';\n\nexport const SAMPLE = %s('sample');\n" "$OLD" "$OLD" > libs/i18n/src/sample.ts; }
leaf_search() { touch_ts libs/feature-search-bar 4; }
shared_catalog() { touch_ts libs/client-catalog 5; }
leaf_support() { touch_ts apps/support 6; }
docs_readme() { printf '\nTrain evidence note %s.\n' "$TAG" >> README.md; }
leaf_cart() { touch_ts apps/cart 8; }

mr 1 leaf "touch apps/checkout" leaf_checkout
mr 2 rename-a "rename $OLD to $NEW (passes alone)" rename_a
mr 3 uses-old-b "new caller of $OLD (passes alone)" uses_old_b
mr 4 leaf "touch libs/feature-search-bar" leaf_search
mr 5 shared "touch libs/client-catalog" shared_catalog
mr 6 leaf "touch apps/support" leaf_support
mr 7 docs "README note" docs_readme
mr 8 leaf "touch apps/cart" leaf_cart
echo "8 MRs open with auto-merge. Watch: acme-ui → Merge requests → train-evidence label, and the merge train."
