# Security Policy

## Scope & Threat Model

MelisCode is a local-first coding-agent server and UI designed for:

- Localhost (`127.0.0.1:3772` by default)
- Trusted private networks (LAN or system WireGuard)

MelisCode does **not** include cloud relays, tunnels, Tailscale integration, or telemetry. Do not expose the MelisCode server directly to the public internet without a private VPN (such as WireGuard) or an authenticated reverse proxy.

## Reporting a Vulnerability

Please do **not** open public GitHub issues for security vulnerabilities. Instead, report them privately via GitHub Security Advisories at:

https://github.com/sivteck/meliscode/security/advisories/new

Include reproduction steps, affected version, and any suggested fix.
