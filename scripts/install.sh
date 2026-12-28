#!/bin/sh
# Idempotent installer for MelisCode from GitHub Releases.
# Uses standalone native binaries on macOS arm64, Linux x64 (glibc), and Alpine Linux arm64 (musl).
# Falls back to the pure-JS server archive (requires Node.js 22+) on other platforms.
#
#   curl -fsSL https://raw.githubusercontent.com/sivteck/meliscode/main/scripts/install.sh | sh
#
# Options:
#   --service                  Install/update & start background service (systemd/OpenRC/launchd) without prompting
#   --no-service               Skip background service setup without prompting
#   --openrc / --no-openrc     Aliases for --service / --no-service (Alpine OpenRC)
#
# Environment:
#   MELISCODE_VERSION          Exact release tag to install (default: v0.1.8)
#   MELISCODE_HOME             MelisCode data directory (default: ~/.meliscode)
#   MELISCODE_INSTALL_BIN_DIR  Where the `meliscode` command goes (default: ~/.local/bin)
#   MELISCODE_SERVICE          1 to install/restart service, 0 to skip, ask (default) to prompt
set -eu

repo="sivteck/meliscode"
default_version="v0.1.8"
tag="${MELISCODE_VERSION:-$default_version}"
case "$tag" in
  v*) ;;
  *) tag="v$tag" ;;
esac
version="${tag#v}"
base_url="https://github.com/${repo}/releases/download/${tag}"
meliscode_home="${MELISCODE_HOME:-$HOME/.meliscode}"
bin_dir="${MELISCODE_INSTALL_BIN_DIR:-$HOME/.local/bin}"
install_service="${MELISCODE_SERVICE:-${MELISCODE_OPENRC:-ask}}"
explicit_openrc=0
if [ -n "${MELISCODE_OPENRC:-}" ] && [ "${MELISCODE_OPENRC}" = "1" ]; then
  explicit_openrc=1
fi

for arg in "$@"; do
  case "$arg" in
    --service) install_service=1 ;;
    --openrc) install_service=1; explicit_openrc=1 ;;
    --no-service|--no-openrc) install_service=0 ;;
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

prompt_yes_no() {
  prompt="$1"
  default_ans="$2"
  if ! [ -r /dev/tty ]; then
    [ "$default_ans" = "y" ]
    return
  fi
  if [ "$default_ans" = "y" ]; then
    printf '%s [Y/n] ' "$prompt" >/dev/tty
  else
    printf '%s [y/N] ' "$prompt" >/dev/tty
  fi
  IFS= read -r reply </dev/tty || reply=""
  case "$reply" in
    y|Y|yes|YES) return 0 ;;
    n|N|no|NO) return 1 ;;
    "") [ "$default_ans" = "y" ] && return 0 || return 1 ;;
    *) return 1 ;;
  esac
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
export MELISCODE_CLI_PATH="${wrapper}"
exec "${runtime_dir}/current/meliscode" "\$@"
EOF
else
  cat >"$wrapper_tmp" <<EOF
#!/bin/sh
export MELISCODE_CLI_PATH="${wrapper}"
exec node "${runtime_dir}/current/dist/bin.mjs" "\$@"
EOF
fi
chmod +x "$wrapper_tmp"
mv -f "$wrapper_tmp" "$wrapper"

if [ -x "${runtime_dir}/current/melis" ]; then
  melis_wrapper="${bin_dir}/melis"
  melis_wrapper_tmp="${melis_wrapper}.tmp.$$"
  cat >"$melis_wrapper_tmp" <<EOF
#!/bin/sh
exec "${runtime_dir}/current/melis" "\$@"
EOF
  chmod +x "$melis_wrapper_tmp"
  mv -f "$melis_wrapper_tmp" "$melis_wrapper"
fi

printf '\nInstalled MelisCode %s to %s\n' "$tag" "$wrapper"

service_started=0
install_openrc="$install_service"
has_openrc=0
has_openrc_user=0
openrc_version=""
openrc_supports_user=0
orig_xdg_runtime_dir="${XDG_RUNTIME_DIR:-}"
if command -v rc-service >/dev/null 2>&1 && command -v rc-update >/dev/null 2>&1; then
  has_openrc=1
  if command -v openrc >/dev/null 2>&1; then
    openrc_version="$(openrc --version 2>/dev/null | sed -n 's/.* \([0-9][0-9]*\.[0-9][0-9]*[^ ]*\).*/\1/p' | head -n 1)"
    orc_major="${openrc_version%%.*}"
    orc_rest="${openrc_version#*.}"
    orc_minor="${orc_rest%%.*}"
    if [ -n "$orc_major" ] && [ -n "$orc_minor" ] && [ -x /etc/init.d/user ]; then
      if [ "$orc_major" -gt 0 ] 2>/dev/null || [ "$orc_minor" -ge 60 ] 2>/dev/null; then
        openrc_supports_user=1
      fi
    fi
  fi
  if [ "$(id -u)" -ne 0 ]; then
    if [ -z "${XDG_RUNTIME_DIR:-}" ] && [ -d "/run/user/$(id -u)" ]; then
      export XDG_RUNTIME_DIR="/run/user/$(id -u)"
    fi
    if rc-service --user -l >/dev/null 2>&1 && rc-update --user show >/dev/null 2>&1; then
      has_openrc_user=1
    fi
  fi
fi

user_rc_dir="${XDG_CONFIG_HOME:-$HOME/.config}/rc"
user_initd="${user_rc_dir}/init.d/meliscode"
user_confd="${user_rc_dir}/conf.d/meliscode"

openrc_scope=""
if [ "$has_openrc_user" -eq 1 ]; then
  openrc_scope="user"
elif [ "$has_openrc" -eq 1 ]; then
  openrc_scope="system"
fi
if [ -x "$user_initd" ] && [ "$has_openrc_user" -eq 1 ]; then
  openrc_scope="user"
elif [ -x /etc/init.d/meliscode ] && [ "$has_openrc" -eq 1 ] && [ ! -x "$user_initd" ]; then
  openrc_scope="system"
fi

if [ "$install_openrc" = "ask" ] && [ "$has_openrc" -eq 1 ]; then
  if [ -r /dev/tty ]; then
    printf '\n'
    svc_user="$(id -un)"
    if [ "$openrc_scope" = "user" ]; then
      if [ -x "$user_initd" ]; then
        if prompt_yes_no "Update and restart user OpenRC service meliscode?" "y"; then
          install_openrc=1
        else
          install_openrc=0
        fi
      else
        if prompt_yes_no "OpenRC user services detected. Set up rootless MelisCode background service (no doas/sudo needed)?" "n"; then
          install_openrc=1
        else
          install_openrc=0
        fi
      fi
    elif [ "$(id -u)" -ne 0 ] && [ "$openrc_supports_user" -eq 1 ] && [ ! -x /etc/init.d/meliscode ]; then
      printf 'OpenRC %s supports rootless user services (not enabled yet for %s).\n' "$openrc_version" "$svc_user" >/dev/tty
      printf 'Enabling user.%s uses doas/sudo once to create /etc/init.d/user.%s and start your user OpenRC instance.\n' "$svc_user" "$svc_user" >/dev/tty
      printf 'MelisCode and its agents then run and update completely rootless under %s.\n' "$user_rc_dir" >/dev/tty
      if prompt_yes_no "Enable OpenRC user services for ${svc_user} and install MelisCode rootless?" "n"; then
        svc_uid="$(id -u)"
        svc_group="$(id -gn)"
        user_conf_tmp="${tmp_dir}/user.confd"
        mkdir -p "${user_rc_dir}/init.d" "${user_rc_dir}/conf.d" "${user_rc_dir}/runlevels/default"
        cat >"$user_conf_tmp" <<EOF
# Created by MelisCode installer so openrc-user has XDG_RUNTIME_DIR on boot.
export XDG_RUNTIME_DIR="/run/user/${svc_uid}"
if [ "\${RC_CMD:-}" = "start" ] && [ "\$(id -u)" -eq 0 ]; then
  checkpath -d -m 0755 /run/user
  checkpath -d -o "${svc_user}:${svc_group}" -m 0700 "\${XDG_RUNTIME_DIR}"
fi
EOF
        run_root ln -sf /etc/init.d/user "/etc/init.d/user.${svc_user}"
        if [ ! -f "/etc/conf.d/user.${svc_user}" ] || grep -q '^# Created by MelisCode installer' "/etc/conf.d/user.${svc_user}" 2>/dev/null; then
          run_root install -m 0644 "$user_conf_tmp" "/etc/conf.d/user.${svc_user}"
        fi
        run_root mkdir -p "/run/user/${svc_uid}"
        run_root chown "${svc_user}:${svc_group}" "/run/user/${svc_uid}"
        run_root chmod 0700 "/run/user/${svc_uid}"
        if ! rc-update show default 2>/dev/null | grep -qw "user.${svc_user}"; then
          run_root rc-update add "user.${svc_user}" default
        fi
        if rc-service "user.${svc_user}" status >/dev/null 2>&1 || run_root rc-service "user.${svc_user}" start; then
          export XDG_RUNTIME_DIR="${XDG_RUNTIME_DIR:-/run/user/${svc_uid}}"
          has_openrc_user=1
          openrc_scope="user"
          install_openrc=1
        else
          printf 'Could not start user.%s; falling back to system OpenRC service option.\n' "$svc_user" >/dev/tty
          if prompt_yes_no "Set up MelisCode as a system OpenRC service instead (runs strictly as ${svc_user}, never root)?" "n"; then
            openrc_scope="system"
            install_openrc=1
          else
            install_openrc=0
          fi
        fi
      else
        install_openrc=0
      fi
    else
      if [ -x /etc/init.d/meliscode ]; then
        printf 'System OpenRC service detected (uses doas/sudo only to update /etc/init.d/meliscode; MelisCode runs strictly as %s, never root).\n' "$svc_user" >/dev/tty
        if prompt_yes_no "Update and restart system OpenRC service meliscode?" "y"; then
          install_openrc=1
        else
          install_openrc=0
        fi
      else
        printf 'OpenRC %s detected (rootless user services require OpenRC >= 0.60).\n' "${openrc_version:-}" >/dev/tty
        printf 'Setting up a system service uses doas/sudo only to install /etc/init.d/meliscode and register it with rc-update.\n' >/dev/tty
        printf 'MelisCode and its agents still run strictly as %s (never root).\n' "$svc_user" >/dev/tty
        if prompt_yes_no "Set up MelisCode as a system OpenRC background service?" "n"; then
          install_openrc=1
        else
          install_openrc=0
        fi
      fi
    fi
  else
    install_openrc=0
  fi
fi

if [ "$install_openrc" = "1" ] && [ "$has_openrc" -eq 0 ] && [ "$explicit_openrc" -eq 1 ]; then
  fail "OpenRC (rc-service / rc-update) was not found on this system"
fi

if [ "$install_openrc" = "1" ] && [ "$has_openrc" -eq 1 ]; then
  svc_user="$(id -un)"
  svc_group="$(id -gn)"
  conf_target="/etc/conf.d/meliscode"
  if [ "$openrc_scope" = "user" ]; then
    conf_target="$user_confd"
  fi
  svc_host="${MELISCODE_HOST:-}"
  if [ -z "$svc_host" ]; then
    if [ ! -f "$conf_target" ] && [ -r /dev/tty ] && prompt_yes_no "Listen on 0.0.0.0 for LAN / WireGuard access?" "n"; then
      svc_host="0.0.0.0"
    else
      svc_host="127.0.0.1"
    fi
  fi
  svc_port="${MELISCODE_PORT:-3772}"
  init_tmp="${tmp_dir}/meliscode.initd"
  conf_tmp="${tmp_dir}/meliscode.confd"

  if [ "$openrc_scope" = "user" ]; then
    cat >"$init_tmp" <<'EOF'
#!/sbin/openrc-run

name="meliscode"
description="MelisCode server (user service)"

: "${MELISCODE_HOME:=${HOME}/.meliscode}"
: "${MELISCODE_BIN:=${HOME}/.local/bin/meliscode}"
: "${MELISCODE_HOST:=127.0.0.1}"
: "${MELISCODE_PORT:=3772}"
: "${MELISCODE_LOG:=${MELISCODE_HOME}/logs/openrc.log}"

command="${MELISCODE_BIN}"
command_args="serve"
command_background="yes"

supervisor="supervise-daemon"
pidfile="${XDG_RUNTIME_DIR:-/tmp}/${RC_SVCNAME}-${USER:-user}.pid"
output_log="${MELISCODE_LOG}"
error_log="${MELISCODE_LOG}"

start_pre() {
  export PATH="${HOME}/.local/bin:${PATH}"
  export MELISCODE_HOME
  export MELISCODE_HOST
  export MELISCODE_PORT
  mkdir -p "$(dirname "${MELISCODE_LOG}")"
}
EOF

    cat >"$conf_tmp" <<EOF
# Configuration for ${user_initd} (rootless OpenRC user service)
MELISCODE_HOME="${meliscode_home}"
MELISCODE_BIN="${wrapper}"
MELISCODE_HOST="${svc_host}"
MELISCODE_PORT="${svc_port}"
EOF

    mkdir -p "${user_rc_dir}/init.d" "${user_rc_dir}/conf.d"
    install -m 0755 "$init_tmp" "$user_initd"
    if [ ! -f "$user_confd" ]; then
      install -m 0644 "$conf_tmp" "$user_confd"
    else
      printf 'Keeping existing %s\n' "$user_confd"
    fi

    if ! rc-update --user show default 2>/dev/null | grep -qw meliscode; then
      rc-update --user add meliscode default
    fi

    if rc-service --user meliscode status >/dev/null 2>&1; then
      rc-service --user meliscode restart
    else
      rc-service --user meliscode start
    fi
    printf 'Rootless OpenRC user service meliscode is enabled and running.\n'
    service_started=1
    if [ -z "$orig_xdg_runtime_dir" ]; then
      printf '\nTo run `rc-service --user meliscode ...` in future shells, add to ~/.profile:\n  export XDG_RUNTIME_DIR="/run/user/%s"\n' "$(id -u)"
    fi
  else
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
  export PATH="${user_home}/.local/bin:${PATH}"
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
    printf 'OpenRC service meliscode is enabled and running (as %s).\n' "$svc_user"
    service_started=1
  fi
elif [ "$has_openrc_user" -eq 1 ] && [ -x "$user_initd" ] && rc-service --user meliscode status >/dev/null 2>&1; then
  printf '\nNote: OpenRC user service meliscode is running; restart it to use %s:\n  rc-service --user meliscode restart\n' "$tag"
elif [ -x /etc/init.d/meliscode ] && [ "$has_openrc" -eq 1 ] && rc-service meliscode status >/dev/null 2>&1; then
  printf '\nNote: OpenRC service meliscode is running; restart it to use %s:\n  rc-service meliscode restart\n' "$tag"
fi

# Linux systemd --user service (when OpenRC is not present)
if [ "$has_openrc" -eq 0 ] && [ "$os" = "Linux" ] && command -v systemctl >/dev/null 2>&1; then
  has_systemd_user=0
  if [ "$(id -u)" -ne 0 ]; then
    if [ -z "${XDG_RUNTIME_DIR:-}" ] && [ -d "/run/user/$(id -u)" ]; then
      export XDG_RUNTIME_DIR="/run/user/$(id -u)"
    fi
    if systemctl --user list-units >/dev/null 2>&1; then
      has_systemd_user=1
    fi
  fi

  systemd_unit_dir="${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user"
  systemd_unit="${systemd_unit_dir}/meliscode.service"
  systemd_env_dir="${XDG_CONFIG_HOME:-$HOME/.config}/meliscode"
  systemd_env="${systemd_env_dir}/server.env"

  install_systemd="$install_service"
  if [ "$install_systemd" = "ask" ] && [ "$has_systemd_user" -eq 1 ]; then
    if [ -r /dev/tty ]; then
      printf '\n'
      if [ -f "$systemd_unit" ]; then
        if prompt_yes_no "Update and restart systemd user service meliscode?" "y"; then
          install_systemd=1
        else
          install_systemd=0
        fi
      else
        if prompt_yes_no "Set up MelisCode as a background systemd user service?" "y"; then
          install_systemd=1
        else
          install_systemd=0
        fi
      fi
    else
      install_systemd=0
    fi
  fi

  if [ "$install_systemd" = "1" ]; then
    if [ "$has_systemd_user" -eq 0 ]; then
      fail "systemd user session (systemctl --user) is not available in this shell"
    fi
    svc_host="${MELISCODE_HOST:-}"
    if [ -z "$svc_host" ]; then
      if [ ! -f "$systemd_env" ] && [ -r /dev/tty ] && prompt_yes_no "Listen on 0.0.0.0 for LAN / WireGuard access?" "n"; then
        svc_host="0.0.0.0"
      else
        svc_host="127.0.0.1"
      fi
    fi
    svc_port="${MELISCODE_PORT:-3772}"

    mkdir -p "$systemd_unit_dir" "$systemd_env_dir"
    if [ ! -f "$systemd_env" ]; then
      cat >"$systemd_env" <<EOF
# Configuration for systemd user service meliscode.service
MELISCODE_HOME=${meliscode_home}
MELISCODE_HOST=${svc_host}
MELISCODE_PORT=${svc_port}
EOF
    else
      printf 'Keeping existing %s\n' "$systemd_env"
    fi

    cat >"$systemd_unit" <<EOF
[Unit]
Description=MelisCode server
After=network-online.target

[Service]
Type=simple
Environment="PATH=${bin_dir}:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin"
Environment="MELISCODE_HOME=${meliscode_home}"
EnvironmentFile=-${systemd_env}
ExecStart=${wrapper} serve
Restart=on-failure
RestartSec=2

[Install]
WantedBy=default.target
EOF

    systemctl --user daemon-reload
    systemctl --user enable meliscode.service >/dev/null 2>&1 || true
    systemctl --user restart meliscode.service
    printf 'systemd user service meliscode is enabled and running.\n'
    printf '  Logs:   journalctl --user -u meliscode -f\n'
    printf '  Status: systemctl --user status meliscode\n'
    if command -v loginctl >/dev/null 2>&1; then
      linger_state="$(loginctl show-user "$(id -un)" -p Linger --value 2>/dev/null || true)"
      if [ "$linger_state" != "yes" ]; then
        printf '  Tip:    run `loginctl enable-linger %s` to keep it running after SSH logout.\n' "$(id -un)"
      fi
    fi
    service_started=1
  elif [ "$has_systemd_user" -eq 1 ] && [ -f "$systemd_unit" ] && systemctl --user is-active --quiet meliscode.service 2>/dev/null; then
    printf '\nNote: systemd user service meliscode is running; restart it to use %s:\n  systemctl --user restart meliscode\n' "$tag"
  fi
fi

# macOS launchd user LaunchAgent
if [ "$os" = "Darwin" ] && command -v launchctl >/dev/null 2>&1; then
  launchd_label="dev.meliscode.server"
  launchd_dir="${HOME}/Library/LaunchAgents"
  launchd_plist="${launchd_dir}/${launchd_label}.plist"
  launchd_log="${meliscode_home}/logs/launchd.log"
  launchd_domain="gui/$(id -u)"

  install_launchd="$install_service"
  if [ "$install_launchd" = "ask" ]; then
    if [ -r /dev/tty ]; then
      printf '\n'
      if [ -f "$launchd_plist" ]; then
        if prompt_yes_no "Update and restart macOS LaunchAgent (${launchd_label})?" "y"; then
          install_launchd=1
        else
          install_launchd=0
        fi
      else
        if prompt_yes_no "Set up MelisCode as a background macOS LaunchAgent?" "y"; then
          install_launchd=1
        else
          install_launchd=0
        fi
      fi
    else
      install_launchd=0
    fi
  fi

  if [ "$install_launchd" = "1" ]; then
    svc_host="${MELISCODE_HOST:-}"
    svc_port="${MELISCODE_PORT:-}"
    if [ -f "$launchd_plist" ]; then
      if [ -z "$svc_host" ]; then
        svc_host="$(sed -n '/<key>MELISCODE_HOST<\/key>/{n;s/.*<string>\(.*\)<\/string>.*/\1/p;}' "$launchd_plist" | head -n 1)"
      fi
      if [ -z "$svc_port" ]; then
        svc_port="$(sed -n '/<key>MELISCODE_PORT<\/key>/{n;s/.*<string>\(.*\)<\/string>.*/\1/p;}' "$launchd_plist" | head -n 1)"
      fi
    fi
    if [ -z "$svc_host" ]; then
      if [ ! -f "$launchd_plist" ] && [ -r /dev/tty ] && prompt_yes_no "Listen on 0.0.0.0 for LAN / WireGuard access?" "n"; then
        svc_host="0.0.0.0"
      else
        svc_host="127.0.0.1"
      fi
    fi
    svc_port="${svc_port:-3772}"

    mkdir -p "$launchd_dir" "$(dirname "$launchd_log")"
    cat >"$launchd_plist" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${launchd_label}</string>
  <key>ProgramArguments</key>
  <array>
    <string>${wrapper}</string>
    <string>serve</string>
  </array>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key>
    <string>${bin_dir}:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin</string>
    <key>MELISCODE_HOME</key>
    <string>${meliscode_home}</string>
    <key>MELISCODE_HOST</key>
    <string>${svc_host}</string>
    <key>MELISCODE_PORT</key>
    <string>${svc_port}</string>
  </dict>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <dict>
    <key>SuccessfulExit</key>
    <false/>
  </dict>
  <key>StandardOutPath</key>
  <string>${launchd_log}</string>
  <key>StandardErrorPath</key>
  <string>${launchd_log}</string>
</dict>
</plist>
EOF

    launchctl bootout "${launchd_domain}/${launchd_label}" >/dev/null 2>&1 || true
    launchctl bootstrap "${launchd_domain}" "$launchd_plist"
    launchctl kickstart -k "${launchd_domain}/${launchd_label}" >/dev/null 2>&1 || true
    printf 'macOS LaunchAgent %s is enabled and running.\n' "$launchd_label"
    printf '  Logs: tail -f %s\n' "$launchd_log"
    printf '  Stop: launchctl bootout %s/%s\n' "$launchd_domain" "$launchd_label"
    service_started=1
  elif [ -f "$launchd_plist" ] && launchctl print "${launchd_domain}/${launchd_label}" >/dev/null 2>&1; then
    printf '\nNote: macOS LaunchAgent %s is running; restart it to use %s:\n  launchctl kickstart -k %s/%s\n' "$launchd_label" "$tag" "$launchd_domain" "$launchd_label"
  fi
fi

if [ "$install_service" = "1" ] && [ "$service_started" -eq 0 ]; then
  fail "no supported background service manager found (OpenRC, systemd --user, or macOS launchd)"
fi

case ":${PATH}:" in
  *":${bin_dir}:"*) ;;
  *)
    printf '\nAdd %s to your PATH:\n  export PATH="%s:$PATH"\n' "$bin_dir" "$bin_dir"
    ;;
esac
if [ "$service_started" -eq 1 ]; then
  printf '\nServer is running in the background. Pair a client with:\n  meliscode pair\n'
else
  printf '\nStart in the foreground:\n  meliscode          (opens browser, default: http://127.0.0.1:3772)\n  meliscode serve    (headless, prints pairing URL & QR)\n'
  printf 'For LAN / WireGuard: MELISCODE_HOST=0.0.0.0 meliscode serve\n'
fi
