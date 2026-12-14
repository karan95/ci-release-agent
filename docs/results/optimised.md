## OPTIMISED (after): 20-MR typical mix, waves of 5: 20 pipelines

| Metric | Value |
|---|---|
| Wall time p50 (created → finished, queue included) | **4.6m** |
| Wall time p90 | 8.4m |
| Min / max | 3.0m / 9.4m |
| Time to first failure p50 (failed pipelines) | 0.9m |
| Failed pipelines | 1 |

| Job group | runs | run p50 | queue p50 | queue p90 |
|---|---|---|---|---|
| cra:plan | 20 | 0.3m | 0.0m | 0.0m |
| e2e smoke | 16 | 0.2m | 0.0m | 0.1m |
| build apps | 28 | 2.6m | 1.2m | 3.1m |
| test | 30 | 1.3m | 0.7m | 2.4m |
| typecheck | 27 | 1.2m | 0.2m | 2.4m |
| secrets | 20 | 0.1m | 0.1m | 2.9m |
| lint | 20 | 0.3m | 0.1m | 2.8m |
| build libs | 12 | 1.0m | 0.8m | 2.7m |
| deploy | 6 | 0.2m | 0.0m | 0.1m |
| e2e affected | 15 | 2.5m | 0.1m | 0.1m |
