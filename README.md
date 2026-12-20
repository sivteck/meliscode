# MelisCode

> **Melis** (*மெலிஸ்*) — Tamil for **"Lean"**

Built on the great foundation of [T3 Code](https://github.com/pingdotgg/t3code), MelisCode is an **unofficial, independent** fork tailored for a smaller local and LAN/WireGuard workflow with **Melis** (our embedded sandboxed Go harness), **Pi**, **Antigravity**, and **Plan / Code Council**. MelisCode is not affiliated with, endorsed by, or sponsored by T3 Code or T3 Tools Inc.

Website: [sivteck.github.io/meliscode](https://sivteck.github.io/meliscode/) &middot; Releases: [github.com/sivteck/meliscode/releases](https://github.com/sivteck/meliscode/releases)

---

## Quick Install

- **macOS `arm64`, Linux `amd64` (Debian, Ubuntu, Arch), & Alpine Linux `arm64` (musl):** installs standalone native bundles (`meliscode` + static `melis` Go harness binary) — **no Node.js required**.
- **Other Linux architectures (e.g. Alpine `x86_64`):** uses the portable archive (`meliscode-server.tar.gz`) with system **Node.js 22+ LTS** (`apk add nodejs curl tar`).

```sh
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

## Embedded `melis` Sandboxed Harness

MelisCode ships with **`melis`** (`tools/melis/`), a standalone static Go coding-agent harness inspired by [FreeHand](https://github.com/microsoft/FreeHand), integrated as a first-class provider (`packages/provider-melis/`):

- **Lean agent loop:** ~150-word system prompt, single `bash` tool, editable `/melis/transcript.json` mounted outside `/workspace` (keeps `git status` clean), per-step context meter, fallback rolling compaction, mid-turn steering, and interrupt/stop.
- **Pi-compatible multi-provider LLM catalog:** configure multiple OpenAI-compatible endpoints (OpenAI, OpenRouter, Ollama, LM Studio, Groq, DeepSeek, or custom) in **Settings → Providers → Melis** or via a Pi-compatible `~/.meliscode/melis/models.json`. Models are grouped as `provider/model` in the composer picker with per-turn model switching and optional `Thinking` effort controls.
- **Host-only credentials:** API keys are stored encrypted in MelisCode's `ServerSecretStore` (or resolved from host env vars such as `OPENAI_API_KEY`) and **never** enter the sandbox environment.
- **Reusable Sandbox Profiles:** create, clone, and configure portable profiles via the multi-tab **Sandbox Profile Configuration Modal** (`Runtime`, `Workspace`, `Network`, `Packages`, `Limits`, `JSON`) — includes built-in presets for **Alpine · Offline Code**, **Debian · Disposable Data**, and **Alpine · Allowlist Fetch**.
- **Sandbox backends (fail-closed by default):**
  - **Linux (`amd64` / `arm64`, musl & glibc):** `warm-overlay` (`bwrap --overlay` + SHA-256 verified Alpine 3.21 `apk` & Debian Bookworm `apt` OCI rootfs + PID-1 init + `seccomp-unotify` / static BPF allowlist + `cgroupv2` limits + multi-UID `unshare`), plus `cold-bwrap` and `nsjail`.
  - **macOS 26/27+ (`arm64`):** `apple-container` (`Virtualization.framework` Linux micro-VM per session via Apple's `container` CLI with `--network none`, `--publish-socket`, `--cpus`, `--memory`, `--read-only`).
- **Network & package controls:** `off` (default — zero network), `allowlist` (host UDS egress proxy blocking RFC1918/loopback/link-local/metadata IPs with request/byte/method/port/TTL caps), or `host`; offline verified `apk` & `apt` package broker against curated groups and denylists.
- **Workspace modes & disposable runs:** `project` (RW repo/worktree), `project-ro` (RO repo + writable `/outputs`), and `disposable` (ephemeral temp workspace with `inputs/` and symlink-rejecting `outputs/` artifact collection).

Useful `melis` CLI commands (installed to `~/.local/bin/melis`):

```sh
melis capabilities                          # Inspect host sandbox backends & rootfs status
melis rootfs ensure --distro alpine         # Pull & verify Alpine 3.21 OCI rootfs (Linux warm-overlay)
melis rootfs ensure --distro debian         # Pull & verify Debian Bookworm OCI rootfs (Linux warm-overlay)
melis models                                # List resolved provider/model catalog from models.json
melis profiles                              # Print built-in sandbox profiles & package groups
```

---

## Council (Multi-Model Send)

MelisCode supports running multiple models in parallel from any new draft thread—select 2+ models in the composer's Model Picker and toggle between:

- **Plan Council (shared workspace, no worktrees):** runs every selected model read-only (`interactionMode: "plan"`) against your project directory. Works in any folder (Git or non-Git) with zero worktrees created—ideal for architecture, debugging, and code review.
- **Code Council (isolated Git worktrees):** spawns one coding thread + one isolated Git worktree per selected model so agents can implement in parallel without file conflicts. Deleting a thread cleans up its worktree.

---

## Differences from T3 Code

| Area                   | T3 Code (Upstream)                                                              | MelisCode                                                                                                        |
| ---------------------- | ------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| **Providers**          | Codex, Claude Code, Cursor, Grok, OpenCode, Antigravity, Kiro, Pi, ACP Registry | **Melis** (embedded sandboxed Go harness), **Pi** (native RPC), and **Antigravity** (ACP)                        |
| **Sandboxing**         | Provider-managed                                                                | Built-in **Melis** sandbox profiles (Linux OverlayFS/bwrap/seccomp/cgroupv2 & macOS Apple Container micro-VMs)   |
| **Chat & Threads**     | Swarms, workflows, complex thread orchestration, Labs                           | Single-thread chat, **Sidechat**, **Context Handoff**, and **Council** (Plan shared / Code worktrees)            |
| **Git & Diffs**        | GitHub/GitLab/forge PRs, issues, review sync                                    | Local Git diffs, **Git worktrees**, branch commits, **Copy / Download / Email Git Patch**                        |
| **Networking**         | T3 Connect relay, Tailscale, preview tunnels, SSH                               | Direct **LAN / system WireGuard** remote environments only                                                       |
| **Tools & Extensions** | Built-in T3 MCP, integrated terminal, open in VS Code / SSH                     | Files viewer and local Git diff review only                                                                      |
| **Telemetry**          | Optional analytics & OTLP tracing                                               | No telemetry                                                                                                     |
| **Default Port**       | `3773`                                                                          | **`3772`** (can run alongside T3 Code without port conflicts)                                                    |
| **Platforms**          | Web, macOS/Windows/Linux desktop, iOS & Android mobile                          | **macOS** & Linux (**Debian, Ubuntu, Arch Linux, Alpine**) standalone server + bundled web UI + `melis` binary   |
| **Config & State**     | `~/.t3` (`T3CODE_HOME`)                                                         | Isolated in **`~/.meliscode`** (override with `MELISCODE_HOME`); never reads or writes `~/.t3`                   |
| **Branding**           | T3 Code UI, prompts, client identifiers, and icons                              | Rebranded to **MelisCode** with custom logo, favicons, and app icons                                             |

### Out of Scope for MelisCode

T3 Code is a full-featured platform; MelisCode trims the scope down to a smaller, local-first setup and leaves out:

- **Additional Providers:** Codex, Claude Code, Cursor, Grok, OpenCode, Kiro, Muse Code, ACP Registry, and dev replay seeding
- **Extra Orchestration & UI:** Swarms, workflows, integrated terminal, open-in-VS Code, SSH remotes, and Labs features
- **Cloud & Remote Networking:** T3 Connect, relay, Tailscale integration, and preview tunnels
- **Forges & MCP:** GitHub/forge integrations, pull request/issue tracking, and T3 Code MCP
- **Telemetry:** MelisCode has no telemetry or tracing
- **Other Clients & Extra Assets:** Mobile apps, multi-language translation catalogs, vendored `.repos/`, and upstream e2e suites

### What MelisCode Focuses On

- **Melis** (embedded sandboxed Go harness with Pi-compatible multi-provider `models.json`, Alpine `apk` / Debian `apt` offline package broker, egress allowlist proxy, reusable sandbox profiles, and disposable runs)
- **Pi** (native RPC) and **Antigravity** (ACP) with sign-in, token limits, and usage tracking
- **Council** (multi-model send) in **Plan** mode (shared workspace, no worktrees) and **Code** mode (isolated Git worktrees)
- **Sidechat** with adding responses back to the main thread
- **Context Handoff** between threads
- Local **Git Worktrees** (per-thread isolated checkouts in `~/.meliscode/worktrees` with automatic cleanup), **Git Diffs** & **Files** viewer, plus **Copy**, **Download**, and **Email Git Patch**
- **LAN / WireGuard** remote environments (`Settings → Environments`) — compatible with direct connections from **T3 Code** desktop, web, and mobile clients on the same protocol version
- Separate **`~/.meliscode`** config/database directory (`MELISCODE_HOME`) and default port **`3772`**

---

## Security & Supply-Chain Hardening

- **Local-only release builds:** Release archives are built locally (no GitHub Actions build workflows or CI signing secrets), scrub local host paths/tar UIDs/macOS xattrs, and are verified with SHA-256 checksums in `scripts/install.sh`.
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

# Build and test the Go melis harness
cd tools/melis && go test -race ./... && CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" ./cmd/melis

# Build server + bundled web UI only (no desktop app)
vp run build:server

# Package portable pure-JS server archive (dist/meliscode-server.tar.gz)
vp run dist:server

# Cross-build standalone native archives locally (includes bundled static `melis` binary)
PATH="$PWD/node_modules/.bin:$PATH" node apps/server/scripts/cli.ts build-exe --target linux-x64
PATH="$PWD/node_modules/.bin:$PATH" node scripts/build-cli-archive.ts --platform linux --arch x64 --version 0.1.6 --output-dir dist
PATH="$PWD/node_modules/.bin:$PATH" node apps/server/scripts/cli.ts build-exe
PATH="$PWD/node_modules/.bin:$PATH" node scripts/build-cli-archive.ts --platform mac --arch arm64 --version 0.1.6 --output-dir dist
```

---

## License & Attribution

MelisCode is an **unofficial, independent community fork** and is in no way affiliated with, endorsed by, or related to T3 Code or T3 Tools Inc.

MelisCode is licensed under the [MIT License](LICENSE), the same license as upstream [T3 Code](https://github.com/pingdotgg/t3code) (`Copyright (c) 2026 T3 Tools Inc.`). All T3 Code branding and trademarks have been replaced with MelisCode in accordance with upstream's trademark guidelines.
