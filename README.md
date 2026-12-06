# MelisCode

> **Melis** (_மெலிஸ்_) — Tamil for **"Lean"**

A stripped, minimalistic fork of [T3 Code](https://github.com/pingdotgg/t3code), focused on fast local and LAN/WireGuard coding-agent workflows with **Pi** and **Antigravity**.

---

## Differences from T3 Code

| Area                   | T3 Code (Upstream)                                                              | MelisCode                                                                                         |
| ---------------------- | ------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| **Providers**          | Codex, Claude Code, Cursor, Grok, OpenCode, Antigravity, Kiro, Pi, ACP Registry | **Pi** (native RPC) and **Antigravity** (ACP) only — sign-in, token limits, and usage supported   |
| **Chat & Threads**     | Swarms, workflows, complex thread orchestration, Labs                           | Single-thread chat, **Sidechat**, **Context Handoff**, and **Council** (Plan shared / Code worktrees) |
| **Git & Diffs**        | GitHub/GitLab/forge PRs, issues, worktrees, review sync                         | Local Git diffs, branch commits, **Copy Git Patch**, and **Download `.patch`**                    |
| **Networking**         | T3 Connect relay, Tailscale, preview tunnels, SSH                               | Direct **LAN / system WireGuard** remote environments only                                        |
| **Tools & Extensions** | Built-in T3 MCP, integrated terminal, open in VS Code / SSH                     | Removed (Files viewer and local Git diff review kept)                                             |
| **Telemetry**          | Product analytics, OTLP trace proxy, browser tracing                            | Completely removed                                                                                |
| **Platforms**          | Web, macOS/Windows/Linux desktop, iOS & Android mobile                          | **macOS** desktop app + Linux server (**Debian, Ubuntu, Arch Linux, Alpine**) with bundled web UI |
| **Config & State**     | `~/.t3` (`T3CODE_HOME`)                                                         | Isolated in **`~/.meliscode`** (override with `MELISCODE_HOME`); never reads or writes `~/.t3`    |
| **Branding**           | T3 Code UI, prompts, client identifiers, and icons                              | Rebranded to **MelisCode** with custom logo, favicons, and app icons                              |

### What Was Removed

- **Providers:** Codex, Claude Code, Cursor, Grok, OpenCode, Kiro, Muse Code, ACP Registry, and dev replay seeding
- **Orchestration & UI:** Swarms, workflows, integrated terminal, open-in-VS Code, SSH remotes, and all Labs features
- **Networking & Cloud:** T3 Connect, relay, Tailscale integration, and preview tunnels
- **Forges & MCP:** GitHub/forge integrations, pull request/issue tracking, and T3 Code MCP
- **Telemetry:** All analytics, diagnostics export, OTLP traces proxy, and client tracing
- **Other Clients:** Mobile apps (`iOS` / `Android`) and marketing site

### What Was Kept & Added

- **Pi** (native RPC) and **Antigravity** (ACP) with sign-in, token limits, and usage tracking
- **Sidechat** with adding responses back to the main thread
- **Context Handoff** between threads
- **Council** (multi-model send) in **Plan** mode (read-only, shared workspace, no worktrees) or **Code** mode (isolated Git worktree per model)
- Local **Git Diffs** & **Files** viewer, plus **Copy Git Patch** and **Download `.patch`**
- **LAN / WireGuard** remote environments (`Settings → Environments`)
- Separate **`~/.meliscode`** config/database directory (`MELISCODE_HOME`)

---

## Development

```bash
# Install dependencies
vp i

# Run dev server + web UI
vp run dev

# Build web, server, and macOS desktop bundles
vp run build
```

---

## License & Attribution

MelisCode is licensed under the [MIT License](LICENSE), the same license as upstream [T3 Code](https://github.com/pingdotgg/t3code) (`Copyright (c) 2026 T3 Tools Inc.`). All T3 Code branding and trademarks have been replaced with MelisCode in accordance with upstream's trademark guidelines.
