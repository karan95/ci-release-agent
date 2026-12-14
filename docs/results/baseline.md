## BASELINE (before): 3 pipelines

| Metric | Value |
|---|---|
| Wall time p50 (created → finished, queue included) | **37.8m** |
| Wall time p90 | 38.6m |
| Min / max | 37.8m / 38.6m |
| Time to first failure p50 (failed pipelines) | - |
| Failed pipelines | 0 |

| Job group | runs | run p50 | queue p50 | queue p90 |
|---|---|---|---|---|
| e2e | 3 | 7.4m | 0.0m | 0.1m |
| deploy_preview | 3 | 0.1m | 0.0m | 0.1m |
| contract | 3 | 2.5m | 0.0m | 0.0m |
| build | 3 | 8.9m | 0.0m | 0.0m |
| test | 3 | 8.4m | 0.0m | 0.0m |
| typecheck | 3 | 5.5m | 0.1m | 0.1m |
| lint | 3 | 4.2m | 0.0m | 0.0m |
| install | 3 | 0.3m | 0.0m | 0.0m |
