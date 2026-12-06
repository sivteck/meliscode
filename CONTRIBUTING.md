# Contributing to MelisCode

MelisCode is intentionally minimal. Before proposing a change, make sure it aligns with the project's scope in [README.md](README.md):

- **Keep it lean:** prefer deleting or simplifying code over adding abstractions.
- **Supported providers only:** Pi (native RPC) and Antigravity (ACP).
- **No cloud bloat:** no telemetry, relays, preview tunnels, Tailscale, or forge integrations.
- **Isolated state:** runtime data lives in `~/.meliscode` (or `MELISCODE_HOME`), never `~/.t3`.

## Local Setup

Requires Node 22+ and `vp` (Vite+):

```bash
# Install dependencies
vp i

# Run web + server in dev mode
vp run dev

# Build server + bundled web UI only (no desktop app)
vp run build:server

# Build everything (web, server, macOS desktop)
vp run build
```

## Before Opening a PR

1. Run typecheck for packages you changed:
   ```bash
   vp run --filter t3 --filter @t3tools/web typecheck
   ```
2. Run targeted tests for files you modified:
   ```bash
   vp test run <test-files>
   ```
3. Verify `vp run build:server` succeeds cleanly.
