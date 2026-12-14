#!/usr/bin/env bash
# Evidence runs for cra 1.3.x (docs/edge-cases.md §8). Writes docs/results/evidence.txt.
set -uo pipefail
cd "$(dirname "$0")/.."
. ./.env
GL_PROJECT="${GL_PROJECT:-your-group/acme-ui}"; API="https://gitlab.com/api/v4/projects/${GL_PROJECT//\//%2F}"; H="PRIVATE-TOKEN: $GITLAB_API_TOKEN"
OUT=docs/results/evidence.txt; : > "$OUT"
log() { echo "$(date +%H:%M:%S) $*" | tee -a "$OUT"; }
mr_pipeline() { curl -s -H "$H" "$API/merge_requests?source_branch=$1&state=opened" | python3 -c "import json,sys;d=json.load(sys.stdin);print(d[0]['iid'] if d else '')"; }
wait_pipeline() { # $1 = pipeline id
  for _ in $(seq 1 120); do st=$(curl -s -H "$H" "$API/pipelines/$1" | python3 -c "import json,sys;print(json.load(sys.stdin)['status'])"); [[ "$st" =~ ^(success|failed|canceled)$ ]] && break; sleep 15; done; echo "$st"; }
push_mr() { # branch title [label]
  (cd examples/acme-ui && LEFTHOOK=0 git push -q -f -o merge_request.create -o merge_request.target=main -o "merge_request.title=$2" ${3:+-o merge_request.label=$3} origin "$1" >/dev/null 2>&1)
  sleep 25; iid=$(mr_pipeline "$1"); pid=$(curl -s -H "$H" "$API/merge_requests/$iid/pipelines?per_page=1" | python3 -c "import json,sys;print(json.load(sys.stdin)[0]['id'])"); echo "$iid $pid"; }
summary() { node tools/gl.ts status "$1" | sed -n 1p; node tools/gl.ts status "$1" | grep -E "failed|canceled|cra:report" | head -20; }

log "E1 cache down"
curl -s -X POST http://127.0.0.1:18090/__control/down >/dev/null
read -r iid pid < <(push_mr evidence/cache-down "Evidence: cache server down, MR still green")
st=$(wait_pipeline "$pid"); curl -s -X POST http://127.0.0.1:18090/__control/up >/dev/null
log "E1 MR !$iid pipeline $pid → $st (cache back up)"; summary "$pid" >> "$OUT"

log "E2 + E3 fail-fast and flaky"
read -r iid2 pid2 < <(push_mr evidence/fail-fast "Evidence: first failure cancels the rest")
read -r iid3 pid3 < <(push_mr evidence/flaky "Evidence: flaky e2e is reported" "e2e::full")
st2=$(wait_pipeline "$pid2"); st3=$(wait_pipeline "$pid3"); sleep 40   # let cra:report post
log "E2 MR !$iid2 pipeline $pid2 → $st2"; summary "$pid2" >> "$OUT"
log "E3 MR !$iid3 pipeline $pid3 → $st3"; summary "$pid3" >> "$OUT"
for i in $iid2 $iid3; do curl -s -H "$H" "$API/merge_requests/$i/notes?per_page=20" | python3 -c "
import json,sys
n=[x for x in json.load(sys.stdin) if x['body'].startswith('<!-- cra-report -->')]
print('  comment on !$i:', (n[0]['body'].split('\n')[1] if n else 'NONE'))
for l in (n[0]['body'].split('\n') if n else []):
    if 'Flaky' in l or l.startswith('- \`e2e'): print('   ', l[:150])" >> "$OUT"; done

log "E4 release branch"
(cd examples/acme-ui && git push -q -f origin main:release/1.0 2>/dev/null)
sleep 25; pid4=$(curl -s -H "$H" "$API/pipelines?ref=release/1.0&per_page=1" | python3 -c "import json,sys;print(json.load(sys.stdin)[0]['id'])")
st4=$(wait_pipeline "$pid4"); log "E4 release/1.0 pipeline $pid4 → $st4"; node tools/gl.ts status "$pid4" >> "$OUT"
log "done"
