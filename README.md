# MelisCode

> **Melis** (*மெலிஸ்*) — Tamil for **"Lean"**

A stripped, minimalistic fork of [T3 Code](https://github.com/pingdotgg/t3code), focused on fast local and LAN/WireGuard coding-agent workflows with **Pi** and **Antigravity**.

---

## Quick Install (Server + Web UI)

Works on **Debian, Ubuntu, Arch Linux, Alpine, and macOS** (requires Node.js 22+):

```sh
curl -fsSL https://raw.githubusercontent.com/sivteck/meliscode/main/scripts/install.sh | sh
```

Then start MelisCode (default port **`3772`**):

```sh
meliscode
```

For LAN / WireGuard access:

```sh
MELISCODE_HOST=0.0.0.0 meliscode
```

Environment overrides (see [.env.example](.env.example)):
- `MELISCODE_PORT` — server port (default: `3772`)
- `MELISCODE_HOST` — bind address (default: `127.0.0.1`)
- `MELISCODE_HOME` — data & config directory (default: `~/.meliscode`)

---

## Differences from T3 Code

| Area                   | T3 Code (Upstream)                                                              | MelisCode                                                                                             |
| ---------------------- | ------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| **Providers**          | Codex, Claude Code, Cursor, Grok, OpenCode, Antigravity, Kiro, Pi, ACP Registry | **Pi** (native RPC) and **Antigravity** (ACP) only — sign-in, token limits, and usage supported       |
| **Chat & Threads**     | Swarms, workflows, complex thread orchestration, Labs                           | Single-thread chat, **Sidechat**, **Context Handoff**, and **Council** (Plan shared / Code worktrees) |
| **Git & Diffs**        | GitHub/GitLab/forge PRs, issues, worktrees, review sync                         | Local Git diffs, branch commits, **Copy Git Patch**, and **Download `.patch`**                        |
| **Networking**         | T3 Connect relay, Tailscale, preview tunnels, SSH                               | Direct **LAN / system WireGuard** remote environments only                                            |
| **Tools & Extensions** | Built-in T3 MCP, integrated terminal, open in VS Code / SSH                     | Removed (Files viewer and local Git diff review kept)                                                 |
| **Telemetry**          | Product analytics, OTLP trace proxy, browser tracing                            | Completely removed                                                                                    |
| **Default Port**       | `3773`                                                                          | **`3772`** (can run alongside T3 Code without port conflicts)                                         |
| **Platforms**          | Web, macOS/Windows/Linux desktop, iOS & Android mobile                          | **macOS** desktop app + Linux server (**Debian, Ubuntu, Arch Linux, Alpine**) with bundled web UI     |
| **Config & State**     | `~/.t3` (`T3CODE_HOME`)                                                         | Isolated in **`~/.meliscode`** (override with `MELISCODE_HOME`); never reads or writes `~/.t3`        |
| **Branding**           | T3 Code UI, prompts, client identifiers, and icons                              | Rebranded to **MelisCode** with custom logo, favicons, and app icons                                  |

### What Was Removed

- **Providers:** Codex, Claude Code, Cursor, Grok, OpenCode, Kiro, Muse Code, ACP Registry, and dev replay seeding
- **Orchestration & UI:** Swarms, workflows, integrated terminal, open-in-VS Code, SSH remotes, and all Labs features
- **Networking & Cloud:** T3 Connect, relay, Tailscale integration, and preview tunnels
- **Forges & MCP:** GitHub/forge integrations, pull request/issue tracking, and T3 Code MCP
- **Telemetry:** All analytics, diagnostics export, OTLP traces proxy, and client tracing
- **Other Clients & Bloat:** Mobile apps, marketing site, non-English translation catalogs, vendored `.repos/`, and upstream e2e scenarios

### What Was Kept & Added

- **Pi** (native RPC) and **Antigravity** (ACP) with sign-in, token limits, and usage tracking
- **Sidechat** with adding responses back to the main thread
- **Context Handoff** between threads
- **Council** (multi-model send) in **Plan** mode (read-only, shared workspace, no worktrees) or **Code** mode (isolated Git worktree per model)
- Local **Git Diffs** & **Files** viewer, plus **Copy Git Patch** and **Download `.patch`**
- **LAN / WireGuard** remote environments (`Settings → Environments`)
- Separate **`~/.meliscode`** config/database directory (`MELISCODE_HOME`) and default port **`3772`**

---

## Development & Building

```bash
# Install dependencies
vp i

# Run dev server + web UI
vp run dev

# Build server + bundled web UI only (no desktop app)
vp run build:server

# Package portable server release archive (dist/meliscode-server.tar.gz)
vp run dist:server

# Build everything (web, server, macOS desktop)
vp run build
```

---

## License & Attribution

MelisCode is licensed under the [MIT License](LICENSE), the same license as upstream [T3 Code](https://github.com/pingdotgg/t3code) (`Copyright (c) 2026 T3 Tools Inc.`). All T3 Code branding and trademarks have been replaced with MelisCode in accordance with upstream's trademark guidelines.
