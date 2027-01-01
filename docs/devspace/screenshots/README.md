# G3 Code native-window screenshots

Cold start to `GET /health` ready: **2602 ms** (before 4842 ms, target <3000 ms). Idle RSS: **274.1 MB** (before 591.9 MB, target <300 MB).

- Runtime: node dist/bin.mjs (packed, no sourcemaps)
- V8: --max-old-space-size=384 --max-semi-space-size=8

- ![Native window](native-window.png)
- ![Workspaces](workspaces.png)
- ![Composer](composer-session.png)
- ![Provider auth](provider-auth.png)
- ![Health ready](health-ready.png)

See `metrics.json` for the machine-readable record.
