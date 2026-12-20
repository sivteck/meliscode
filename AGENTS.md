# MelisCode

MelisCode is a minimal GUI for coding agents, forked from [T3 Code](https://github.com/pingdotgg/t3code) (MIT). A Node WebSocket server wraps the embedded Melis (sandboxed Go harness), Pi (native RPC), and Antigravity (ACP) providers and serves a web UI and a macOS desktop app. See [README.md](README.md) for what was kept and removed.

## Principles

- Keep it lean. Prefer deleting code over preserving complexity; do not add machinery because it looks architecturally impressive.
- Performance matters: avoid sending too much data over websockets, continuously repainting animations, and hard-to-render lists.
- Remote access is LAN / system WireGuard only. No relay, tunnels, telemetry, or forge integrations.

## Ways to hurt yourself

1. **Killing by pattern.** Never `pkill -f` or kill a PID found by matching a name or path. Kill only a PID you captured at spawn.
2. **Writing to the live install.** `~/.meliscode` is the developer's real MelisCode data. Reading or copying from it is fine; never start a dev server against it or clean it up. Never touch `~/.t3`.
3. **Baking in origins.** Never set `VITE_HTTP_URL` or `VITE_WS_URL` for dev. Dev is single-origin and Vite proxies `/api`, `/ws`, `/oauth`, and `/.well-known`.

## Where code lives

- `apps/server` - WebSocket server, event-sourced orchestration, providers, checkpointing.
- `apps/web` - React/Vite UI (`apps/web/src/components/melis` holds Melis provider & sandbox modals). `apps/desktop` wraps it in Electron.
- `packages/contracts` - Effect/Schema wire contracts.
- `packages/shared`, `packages/client-runtime` - shared runtime utilities and client state.
- `packages/provider-*` - provider adapters (Melis, Pi, ACP, core).
- `tools/melis` - standalone static Go coding-agent harness & sandbox engine (`CGO_ENABLED=0`).

## Verifying

- Before pushing, run typecheck for the packages you changed (`vp run --filter <pkg> typecheck`) and targeted tests (`vp test run <files>`). For Go harness changes, run `cd tools/melis && go test -race ./...`. Do not run repo-wide checks unless asked.
- Give user-visible frontend changes one pass in a real client before handing back.

## Style

- Inferred types over annotations. `any` is the enemy.
- Default to no comment; write one only for a constraint or invariant the code cannot show.
- React effects are only for synchronizing with external systems. Derive in render and act in handlers.
- Never make a PR unless the developer explicitly asks.
- Do not commit plans, research notes, or scratch files.
