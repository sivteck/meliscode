# MelisCode

> **Melis** (*மெலிஸ்*) — Tamil for **"Lean"**

Built on the great foundation of [T3 Code](https://github.com/pingdotgg/t3code), MelisCode is an **unofficial, independent** fork tailored for a smaller local and LAN/WireGuard workflow with **Pi**, **Antigravity**, and **Plan / Code Council**. MelisCode is not affiliated with, endorsed by, or sponsored by T3 Code or T3 Tools Inc.

Website: [sivteck.github.io/meliscode](https://sivteck.github.io/meliscode/) &middot; Releases: [github.com/sivteck/meliscode/releases](https://github.com/sivteck/meliscode/releases)

---

## Quick Install

- **macOS `arm64` & Linux `amd64` (Debian, Ubuntu, Arch):** installs a standalone native binary — **no Node.js required**.
- **Alpine Linux (`x86_64` & `aarch64`, musl):** uses the portable archive (`meliscode-server.tar.gz`) with official system **Node.js LTS** (`apk add nodejs curl tar`).

```sh
# macOS arm64 & Linux amd64 (Debian / Ubuntu / Arch)
curl -fsSL https://raw.githubusercontent.com/sivteck/meliscode/main/scripts/install.sh | sh

# Alpine Linux (musl, x86_64 & aarch64)
apk add nodejs curl tar
curl -fsSL https://raw.githubusercontent.com/sivteck/meliscode/main/scripts/install.sh | sh
```

Start MelisCode (default port **`3772`**):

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

## Council (Multi-Model Send)

MelisCode supports running multiple models in parallel from any new draft thread—select 2+ models in the composer's Model Picker and toggle between:

- **Plan Council (shared workspace, no worktrees):** runs every selected model read-only (`interactionMode: "plan"`) against your project directory. Works in any folder (Git or non-Git) with zero worktrees created—ideal for architecture, debugging, and code review.
- **Code Council (isolated Git worktrees):** spawns one coding thread + one isolated Git worktree per selected model so agents can implement in parallel without file conflicts. Deleting a thread cleans up its worktree.

---

## Differences from T3 Code

| Area                   | T3 Code (Upstream)                                                              | MelisCode                                                                                             |
| ---------------------- | ------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| **Providers**          | Codex, Claude Code, Cursor, Grok, OpenCode, Antigravity, Kiro, Pi, ACP Registry | **Pi** (native RPC) and **Antigravity** (ACP) only — sign-in, token limits, and usage supported       |
| **Chat & Threads**     | Swarms, workflows, complex thread orchestration, Labs                           | Single-thread chat, **Sidechat**, **Context Handoff**, and **Council** (Plan shared / Code worktrees) |
| **Git & Diffs**        | GitHub/GitLab/forge PRs, issues, review sync                                    | Local Git diffs, **Git worktrees**, branch commits, **Copy / Download / Email Git Patch**             |
| **Networking**         | T3 Connect relay, Tailscale, preview tunnels, SSH                               | Direct **LAN / system WireGuard** remote environments only                                            |
| **Tools & Extensions** | Built-in T3 MCP, integrated terminal, open in VS Code / SSH                     | Files viewer and local Git diff review only                                                           |
| **Telemetry**          | Optional analytics & OTLP tracing                                               | No telemetry                                                                                          |
| **Default Port**       | `3773`                                                                          | **`3772`** (can run alongside T3 Code without port conflicts)                                         |
| **Platforms**          | Web, macOS/Windows/Linux desktop, iOS & Android mobile                          | **macOS** & Linux (**Debian, Ubuntu, Arch Linux, Alpine**) standalone server + bundled web UI         |
| **Config & State**     | `~/.t3` (`T3CODE_HOME`)                                                         | Isolated in **`~/.meliscode`** (override with `MELISCODE_HOME`); never reads or writes `~/.t3`        |
| **Branding**           | T3 Code UI, prompts, client identifiers, and icons                              | Rebranded to **MelisCode** with custom logo, favicons, and app icons                                  |

### Out of Scope for MelisCode

T3 Code is a full-featured platform; MelisCode trims the scope down to a smaller, local-first setup and leaves out:

- **Additional Providers:** Codex, Claude Code, Cursor, Grok, OpenCode, Kiro, Muse Code, ACP Registry, and dev replay seeding
- **Extra Orchestration & UI:** Swarms, workflows, integrated terminal, open-in-VS Code, SSH remotes, and Labs features
- **Cloud & Remote Networking:** T3 Connect, relay, Tailscale integration, and preview tunnels
- **Forges & MCP:** GitHub/forge integrations, pull request/issue tracking, and T3 Code MCP
- **Telemetry:** MelisCode has no telemetry or tracing
- **Other Clients & Extra Assets:** Mobile apps, multi-language translation catalogs, vendored `.repos/`, and upstream e2e suites

### What MelisCode Focuses On

- **Pi** (native RPC) and **Antigravity** (ACP) with sign-in, token limits, and usage tracking
- **Council** (multi-model send) in **Plan** mode (shared workspace, no worktrees) and **Code** mode (isolated Git worktrees)
- **Sidechat** with adding responses back to the main thread
- **Context Handoff** between threads
- Local **Git Worktrees** (per-thread isolated checkouts in `~/.meliscode/worktrees` with automatic cleanup), **Git Diffs** & **Files** viewer, plus **Copy**, **Download**, and **Email Git Patch**
- **LAN / WireGuard** remote environments (`Settings → Environments`) — compatible with direct connections from **T3 Code** desktop, web, and mobile clients on the same protocol version
- Separate **`~/.meliscode`** config/database directory (`MELISCODE_HOME`) and default port **`3772`**

---

## Security & Supply-Chain Hardening

- **Local-only release builds:** Release archives are built locally (no GitHub Actions build workflows or CI signing secrets) and verified with SHA-256 checksums in `scripts/install.sh`.
- **Post-quantum release signing (NIST FIPS 204 `ML-DSA-65`):** `scripts/pqc-sign.mjs` signs and verifies release checksums (`SHA256SUMS.txt`) using Node 26's native `node:crypto` `ml-dsa-65` implementation with zero external dependencies.
- **Hardened `pnpm` policy:** `pnpm-workspace.yaml` and `.npmrc` enforce a 7-day quarantine on new package versions (`minimumReleaseAge: 10080`), provenance downgrade protection (`trustPolicy: no-downgrade`), `blockExoticSubdeps: true`, exact pins (`save-exact=true`), disabled pre/post lifecycle scripts, and a strict `allowBuilds` allowlist.
- **Zero GitHub Actions workflows:** Release builds are local-only and the website is served directly from the `gh-pages` branch (no CI runners or third-party Actions).

---

## Local Development & Building

```bash
# Install dependencies
vp i

# Run dev server + web UI
vp run dev

# Build server + bundled web UI only (no desktop app)
vp run build:server

# Package portable pure-JS server archive (dist/meliscode-server.tar.gz)
vp run dist:server

# Cross-build standalone native archives locally (macOS arm64 + Linux amd64)
PATH="$PWD/node_modules/.bin:$PATH" node apps/server/scripts/cli.ts build-exe --target darwin-arm64
PATH="$PWD/node_modules/.bin:$PATH" node scripts/build-cli-archive.ts --platform mac --arch arm64 --version 0.1.0 --output-dir dist
PATH="$PWD/node_modules/.bin:$PATH" node apps/server/scripts/cli.ts build-exe --target linux-x64
PATH="$PWD/node_modules/.bin:$PATH" node scripts/build-cli-archive.ts --platform linux --arch x64 --version 0.1.0 --output-dir dist
```

---

## License & Attribution

MelisCode is an **unofficial, independent community fork** and is in no way affiliated with, endorsed by, or related to T3 Code or T3 Tools Inc.

MelisCode is licensed under the [MIT License](LICENSE), the same license as upstream [T3 Code](https://github.com/pingdotgg/t3code) (`Copyright (c) 2026 T3 Tools Inc.`). All T3 Code branding and trademarks have been replaced with MelisCode in accordance with upstream's trademark guidelines.
