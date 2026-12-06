#!/bin/sh
# Installs the MelisCode server + web UI from GitHub Releases.
# Works on Debian, Ubuntu, Arch Linux, Alpine, and macOS (requires Node.js 22+).
#
#   curl -fsSL https://raw.githubusercontent.com/sivteck/meliscode/main/scripts/install.sh | sh
#
# Environment:
#   MELISCODE_VERSION          exact release tag to install (default: latest)
#   MELISCODE_HOME             MelisCode data directory (default: ~/.meliscode)
#   MELISCODE_INSTALL_BIN_DIR  where the `meliscode` command goes (default: ~/.local/bin)
set -eu

repo="sivteck/meliscode"
archive="meliscode-server.tar.gz"
meliscode_home="${MELISCODE_HOME:-$HOME/.meliscode}"
bin_dir="${MELISCODE_INSTALL_BIN_DIR:-$HOME/.local/bin}"

fail() {
  printf '\nmeliscode install: %s\n' "$1" >&2
  exit 1
}

need_cmd() {
  command -v "$1" >/dev/null 2>&1 || fail "missing required command: $1"
}

download() {
  url="$1"
  dest="$2"
  if command -v curl >/dev/null 2>&1; then
    curl -fsSL "$url" -o "$dest"
  elif command -v wget >/dev/null 2>&1; then
    wget -qO "$dest" "$url"
  else
    fail "need curl or wget to download MelisCode"
  fi
}

sha256_file() {
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$1" | awk '{print $1}'
  elif command -v shasum >/dev/null 2>&1; then
    shasum -a 256 "$1" | awk '{print $1}'
  else
    fail "need sha256sum or shasum to verify download"
  fi
}

need_cmd node
need_cmd tar

node_major="$(node -p 'process.versions.node.split(".")[0]')"
if [ "$node_major" -lt 22 ]; then
  fail "Node.js 22+ is required (found $(node -v))"
fi

if [ -n "${MELISCODE_VERSION:-}" ]; then
  case "$MELISCODE_VERSION" in
    v*) tag="$MELISCODE_VERSION" ;;
    *) tag="v$MELISCODE_VERSION" ;;
  esac
  base_url="https://github.com/${repo}/releases/download/${tag}"
else
  tag="latest"
  base_url="https://github.com/${repo}/releases/latest/download"
fi

tmp_dir="$(mktemp -d)"
trap 'rm -rf "$tmp_dir"' EXIT INT TERM

printf 'Installing MelisCode (%s)...\n' "$tag"
download "${base_url}/${archive}" "${tmp_dir}/${archive}"
download "${base_url}/${archive}.sha256" "${tmp_dir}/${archive}.sha256"

expected="$(awk '{print $1}' "${tmp_dir}/${archive}.sha256")"
actual="$(sha256_file "${tmp_dir}/${archive}")"
if [ "$expected" != "$actual" ]; then
  fail "checksum mismatch (expected ${expected}, got ${actual})"
fi

runtime_dir="${meliscode_home}/runtime"
mkdir -p "$runtime_dir" "$bin_dir"
tar -xzf "${tmp_dir}/${archive}" -C "$tmp_dir"
rm -rf "${runtime_dir}/current"
mv "${tmp_dir}/meliscode-server" "${runtime_dir}/current"

wrapper="${bin_dir}/meliscode"
cat >"$wrapper" <<EOF
#!/bin/sh
exec node "${runtime_dir}/current/dist/bin.mjs" "\$@"
EOF
chmod +x "$wrapper"

printf '\nInstalled MelisCode to %s\n' "$wrapper"
case ":${PATH}:" in
  *":${bin_dir}:"*) ;;
  *)
    printf '\nAdd %s to your PATH:\n  export PATH="%s:$PATH"\n' "$bin_dir" "$bin_dir"
    ;;
esac
printf '\nRun `meliscode` (default: http://127.0.0.1:3772)\n'
printf 'For LAN / WireGuard: MELISCODE_HOST=0.0.0.0 meliscode\n'
