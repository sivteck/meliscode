#!/bin/sh
# Installs MelisCode from GitHub Releases.
# Uses standalone native binaries on macOS arm64 and Linux x64 (glibc) — no Node required.
# Falls back to the pure-JS server archive (requires Node.js 22+) on Alpine / other platforms.
#
#   curl -fsSL https://raw.githubusercontent.com/sivteck/meliscode/main/scripts/install.sh | sh
#
# Environment:
#   MELISCODE_VERSION          exact release tag to install (default: v0.1.1)
#   MELISCODE_HOME             MelisCode data directory (default: ~/.meliscode)
#   MELISCODE_INSTALL_BIN_DIR  where the `meliscode` command goes (default: ~/.local/bin)
set -eu

repo="sivteck/meliscode"
default_version="v0.1.1"
tag="${MELISCODE_VERSION:-$default_version}"
case "$tag" in
  v*) ;;
  *) tag="v$tag" ;;
esac
version="${tag#v}"
base_url="https://github.com/${repo}/releases/download/${tag}"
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

need_cmd tar

os="$(uname -s)"
arch="$(uname -m)"
mode="js"
archive="meliscode-server.tar.gz"
stem="meliscode-server"

is_alpine=0
if [ -f /etc/alpine-release ]; then
  is_alpine=1
fi

if [ "$os" = "Darwin" ] && [ "$arch" = "arm64" ]; then
  mode="native"
  stem="meliscode-${version}-darwin-arm64"
  archive="${stem}.tar.gz"
elif [ "$os" = "Linux" ] && { [ "$arch" = "x86_64" ] || [ "$arch" = "amd64" ]; }; then
  # Alpine x64 uses musl; use the portable archive with system Node.js LTS.
  if [ "$is_alpine" -eq 0 ]; then
    mode="native"
    stem="meliscode-${version}-linux-x64"
    archive="${stem}.tar.gz"
  fi
elif [ "$os" = "Linux" ] && { [ "$arch" = "aarch64" ] || [ "$arch" = "arm64" ]; } && [ "$is_alpine" -eq 1 ]; then
  mode="native"
  stem="meliscode-${version}-linux-arm64-musl"
  archive="${stem}.tar.gz"
fi

if [ "$mode" = "js" ]; then
  if [ "$is_alpine" -eq 1 ]; then
    printf 'Detected Alpine Linux (musl) — using portable archive with system Node.js LTS.\n'
    if ! command -v node >/dev/null 2>&1; then
      fail "Node.js 22+ (LTS) is required on Alpine. Install it first with: apk add nodejs"
    fi
  else
    need_cmd node
  fi
  node_major="$(node -p 'process.versions.node.split(".")[0]')"
  if [ "$node_major" -lt 22 ]; then
    if [ "$is_alpine" -eq 1 ]; then
      fail "Node.js 22+ (LTS) is required on Alpine (found $(node -v)). Upgrade with: apk upgrade nodejs"
    fi
    fail "Node.js 22+ is required for portable install (found $(node -v))"
  fi
fi

tmp_dir="$(mktemp -d)"
trap 'rm -rf "$tmp_dir"' EXIT INT TERM

printf 'Installing MelisCode %s (%s)...\n' "$tag" "$archive"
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
mv "${tmp_dir}/${stem}" "${runtime_dir}/current"

wrapper="${bin_dir}/meliscode"
if [ "$mode" = "native" ]; then
  cat >"$wrapper" <<EOF
#!/bin/sh
exec "${runtime_dir}/current/meliscode" "\$@"
EOF
else
  cat >"$wrapper" <<EOF
#!/bin/sh
exec node "${runtime_dir}/current/dist/bin.mjs" "\$@"
EOF
fi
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
