## after-1.4.0: 20 pipelines

| Metric | Value |
|---|---|
| Wall time p50 (created → finished, queue included) | **5.2m** |
| Wall time p90 | 7.3m |
| Min / max | 1.5m / 10.2m |
| Time to first failure p50 (failed pipelines) | 1.2m |
| Failed pipelines | 1 |

| Job group | runs | run p50 | queue p50 | queue p90 |
|---|---|---|---|---|
| cra:report | 20 | 0.1m | 0.0m | 0.1m |
| cra:plan | 20 | 0.3m | 0.0m | 0.0m |
| e2e affected | 29 | 2.0m | 0.0m | 0.1m |
| build apps | 28 | 2.6m | 0.8m | 3.1m |
| test | 30 | 1.2m | 0.8m | 2.4m |
| typecheck | 27 | 1.2m | 0.6m | 1.8m |
| secrets | 20 | 0.1m | 0.1m | 1.8m |
| lint | 20 | 0.4m | 0.1m | 1.7m |
| build libs | 12 | 1.0m | 0.8m | 1.3m |
| deploy | 6 | 0.2m | 0.0m | 0.1m |
