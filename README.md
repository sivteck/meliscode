A minimalistic T3Code fork
--------------------------

Melis - மெலிஸ்

In Tamil it means "Lean"

Goals:
Removes all UI saying t3code and replace with MelisCode to avoid issues. Same license as T3Code and acknowledge source.
Removes open in VSCode, ssh features as well
Removes support for Codex, Claude Code
Removes complex threads management/council like features, supports only context handoff, nothing else
Removes Terminal support, all lab features
Removes T3 Connect related features completely and also removes tailscale support (Only LAN/system wg)
Removes MCP of T3 code
Removes preview tunnel
Removes all github related features/github references, issues, worktrees
Remove all Telemetry
Supports way to generate git patches.
Supports Sidechat and adding to main thread
Removes all mobile/desktop apps/webui other than macos app
Supports only Pi (native RPC) and Antigravity (ACP) — sign in, token limits, and usage all work
Supports meliscode server in only Debian, Ubuntu, ArchLinux and Alpine
Stores state and config separately in `~/.meliscode` (override with `MELISCODE_HOME`), never touching `~/.t3`
