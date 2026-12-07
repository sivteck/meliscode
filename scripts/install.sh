#!/bin/sh
# Idempotent installer for MelisCode from GitHub Releases.
# Uses standalone native binaries on macOS arm64, Linux x64 (glibc), and Alpine Linux arm64 (musl).
# Falls back to the pure-JS server archive (requires Node.js 22+) on other platforms.
#
#   curl -fsSL https://raw.githubusercontent.com/sivteck/meliscode/main/scripts/install.sh | sh
#   curl -fsSL https://raw.githubusercontent.com/sivteck/meliscode/main/scripts/install.sh | MELISCODE_OPENRC=1 sh
#
# Options:
#   --openrc                   Install/update & start Alpine OpenRC service (same as MELISCODE_OPENRC=1)
#
# Environment:
#   MELISCODE_VERSION          Exact release tag to install (default: v0.1.2)
#   MELISCODE_HOME             MelisCode data directory (default: ~/.meliscode)
#   MELISCODE_INSTALL_BIN_DIR  Where the `meliscode` command goes (default: ~/.local/bin)
#   MELISCODE_OPENRC           Set to 1 on Alpine to configure /etc/init.d/meliscode (default: 0)
#   MELISCODE_HOST             Host for new OpenRC config (default: 127.0.0.1; use 0.0.0.0 for LAN/WireGuard)
#   MELISCODE_PORT             Port for new OpenRC config (default: 3772)
set -eu

repo="sivteck/meliscode"
default_version="v0.1.2"
tag="${MELISCODE_VERSION:-$default_version}"
case "$tag" in
  v*) ;;
  *) tag="v$tag" ;;
esac
version="${tag#v}"
base_url="https://github.com/${repo}/releases/download/${tag}"
meliscode_home="${MELISCODE_HOME:-$HOME/.meliscode}"
bin_dir="${MELISCODE_INSTALL_BIN_DIR:-$HOME/.local/bin}"
install_openrc="${MELISCODE_OPENRC:-0}"

for arg in "$@"; do
  case "$arg" in
    --openrc) install_openrc=1 ;;
    *)
      printf '\nmeliscode install: unknown option: %s\n' "$arg" >&2
      exit 1
      ;;
  esac
done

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

run_root() {
  if [ "$(id -u)" -eq 0 ]; then
    "$@"
  elif command -v doas >/dev/null 2>&1; then
    doas "$@"
  elif command -v sudo >/dev/null 2>&1; then
    sudo "$@"
  else
    fail "root privileges (or doas/sudo) are required to configure /etc/init.d/meliscode"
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
runtime_dir="${meliscode_home}/runtime"
next_dir="${runtime_dir}/next.$$"
wrapper="${bin_dir}/meliscode"
wrapper_tmp="${wrapper}.tmp.$$"

cleanup() {
  rm -rf "$tmp_dir" "$next_dir" "$wrapper_tmp"
}
trap cleanup EXIT INT TERM

printf 'Installing MelisCode %s (%s)...\n' "$tag" "$archive"
download "${base_url}/${archive}" "${tmp_dir}/${archive}"
download "${base_url}/${archive}.sha256" "${tmp_dir}/${archive}.sha256"

expected="$(awk '{print $1}' "${tmp_dir}/${archive}.sha256")"
actual="$(sha256_file "${tmp_dir}/${archive}")"
if [ "$expected" != "$actual" ]; then
  fail "checksum mismatch (expected ${expected}, got ${actual})"
fi

mkdir -p "$runtime_dir" "$bin_dir"
tar -xzf "${tmp_dir}/${archive}" -C "$tmp_dir"

# Atomic runtime swap matching MelisCode's in-app updater (preserves data in $MELISCODE_HOME).
rm -rf "$next_dir" "${runtime_dir}/previous"
mv "${tmp_dir}/${stem}" "$next_dir"
if [ -e "${runtime_dir}/current" ]; then
  mv "${runtime_dir}/current" "${runtime_dir}/previous"
fi
if ! mv "$next_dir" "${runtime_dir}/current"; then
  if [ -e "${runtime_dir}/previous" ] && [ ! -e "${runtime_dir}/current" ]; then
    mv "${runtime_dir}/previous" "${runtime_dir}/current"
  fi
  fail "failed to activate new runtime"
fi
rm -rf "${runtime_dir}/previous"

if [ "$mode" = "native" ]; then
  cat >"$wrapper_tmp" <<EOF
#!/bin/sh
exec "${runtime_dir}/current/meliscode" "\$@"
EOF
else
  cat >"$wrapper_tmp" <<EOF
#!/bin/sh
exec node "${runtime_dir}/current/dist/bin.mjs" "\$@"
EOF
fi
chmod +x "$wrapper_tmp"
mv -f "$wrapper_tmp" "$wrapper"

printf '\nInstalled MelisCode %s to %s\n' "$tag" "$wrapper"

if [ "$install_openrc" = "1" ]; then
  if ! command -v rc-service >/dev/null 2>&1 || ! command -v rc-update >/dev/null 2>&1; then
    fail "OpenRC (rc-service / rc-update) was not found on this system"
  fi
  svc_user="$(id -un)"
  svc_group="$(id -gn)"
  svc_host="${MELISCODE_HOST:-127.0.0.1}"
  svc_port="${MELISCODE_PORT:-3772}"
  init_tmp="${tmp_dir}/meliscode.initd"
  conf_tmp="${tmp_dir}/meliscode.confd"

  cat >"$init_tmp" <<'EOF'
#!/sbin/openrc-run

name="meliscode"
description="MelisCode server"

: "${MELISCODE_USER:=root}"
: "${MELISCODE_GROUP:=${MELISCODE_USER}}"
: "${MELISCODE_HOME:=/home/${MELISCODE_USER}/.meliscode}"
: "${MELISCODE_BIN:=/home/${MELISCODE_USER}/.local/bin/meliscode}"
: "${MELISCODE_HOST:=127.0.0.1}"
: "${MELISCODE_PORT:=3772}"
: "${MELISCODE_LOG:=${MELISCODE_HOME}/logs/openrc.log}"

command="${MELISCODE_BIN}"
command_args="serve"
command_user="${MELISCODE_USER}:${MELISCODE_GROUP}"
command_background="yes"

supervisor="supervise-daemon"
pidfile="/run/${RC_SVCNAME}.pid"
output_log="${MELISCODE_LOG}"
error_log="${MELISCODE_LOG}"

depend() {
  need net
  after firewall
}

start_pre() {
  local user_home
  user_home="$(dirname "${MELISCODE_HOME}")"
  export HOME="${user_home}"
  export PATH="${user_home}/.local/bin:/usr/local/bin:/usr/bin:/bin"
  export MELISCODE_HOME
  export MELISCODE_HOST
  export MELISCODE_PORT
  checkpath -d -o "${command_user}" -m 0750 "$(dirname "${MELISCODE_LOG}")"
}
EOF

  cat >"$conf_tmp" <<EOF
# Configuration for /etc/init.d/meliscode (OpenRC)
MELISCODE_USER="${svc_user}"
MELISCODE_GROUP="${svc_group}"
MELISCODE_HOME="${meliscode_home}"
MELISCODE_BIN="${wrapper}"
MELISCODE_HOST="${svc_host}"
MELISCODE_PORT="${svc_port}"
EOF

  run_root install -m 0755 "$init_tmp" /etc/init.d/meliscode
  if [ ! -f /etc/conf.d/meliscode ]; then
    run_root install -m 0644 "$conf_tmp" /etc/conf.d/meliscode
  else
    printf 'Keeping existing /etc/conf.d/meliscode\n'
  fi

  if ! rc-update show default 2>/dev/null | grep -qw meliscode; then
    run_root rc-update add meliscode default
  fi

  if rc-service meliscode status >/dev/null 2>&1; then
    run_root rc-service meliscode restart
  else
    run_root rc-service meliscode start
  fi
  printf 'OpenRC service meliscode is enabled and running.\n'
elif [ -x /etc/init.d/meliscode ] && command -v rc-service >/dev/null 2>&1; then
  if rc-service meliscode status >/dev/null 2>&1; then
    printf '\nNote: OpenRC service meliscode is running; restart it to use %s:\n  rc-service meliscode restart\n' "$tag"
  fi
fi

case ":${PATH}:" in
  *":${bin_dir}:"*) ;;
  *)
    printf '\nAdd %s to your PATH:\n  export PATH="%s:$PATH"\n' "$bin_dir" "$bin_dir"
    ;;
esac
printf '\nRun `meliscode` (default: http://127.0.0.1:3772)\n'
printf 'For LAN / WireGuard: MELISCODE_HOST=0.0.0.0 meliscode\n'
