# G3 Code native-window screenshots

Playwright drove a top-level Chromium window (not an iframe) against the real G3 Code
process started with `PORT=3773 t3 devspace start`.

Cold start to `GET /health` ready: **4842 ms**. Idle RSS: **591.9 MB**.

- ![Native window after POST /devspace/bootstrap](native-window.png) — signed-in onboarding, no token in the URL
- ![Workspaces / project picker](workspaces.png) — main G3 Code shell after Start without an agent
- ![Composer session](composer-session.png) — New thread with a prompt ready to send
- ![Ready app](health-ready.png) — same origin after `/health` 200

See `metrics.json` for the machine-readable record. Claude Code / Codex / Grok Build CLIs were not installed in this environment; the composer is ready to start a session when they are.
