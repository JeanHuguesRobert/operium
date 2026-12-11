#!/usr/bin/env bash
set -euo pipefail

# Mutate Hosted Workspace session policy in the env file (issue #49).
# Does not grant sudo, publish Caddy, or change KasmVNC passwords.

usage() {
  cat <<'EOF'
Usage:
  configure-hosted-browser-workspace.sh --unix NAME
    [--session kiosk|desktop] [--assurance lab-sesame|mesh-session|future-idp]
    [--bind public|mesh] [--waiver none|principal-lab]
    [--chrome-restart on-exit|off] [--cooldown SECONDS]
    [--idle-mode disabled|human-only] [--idle-seconds SECONDS]
    [--idle-only] [--restart] [--dry-run]

Writes /etc/operium/hosted-browser/<unix>.env after hosted-workspace-policy.sh
allows the pair. Default new values: kiosk, lab-sesame, public, no waiver.
--idle-only requires an existing workspace and explicit idle mode; it changes
only idle policy, never identity, authentication, desktop or network policy.
EOF
}

here="$(cd "$(dirname "$0")" && pwd)"
policy="${here}/hosted-workspace-policy.sh"
env_dir="${OPERIUM_HOSTED_BROWSER_ENV_DIR:-/etc/operium/hosted-browser}"

unix_user=''
session=''
assurance=''
bind=''
waiver=''
chrome_restart=''
cooldown=''
idle_mode=''
idle_seconds=''
idle_only=false
do_restart=false
dry_run=false

while (($#)); do
  case "$1" in
    --unix) unix_user="${2:-}"; shift 2 ;;
    --session) session="${2:-}"; shift 2 ;;
    --assurance) assurance="${2:-}"; shift 2 ;;
    --bind) bind="${2:-}"; shift 2 ;;
    --waiver) waiver="${2:-}"; shift 2 ;;
    --chrome-restart) chrome_restart="${2:-}"; shift 2 ;;
    --cooldown) cooldown="${2:-}"; shift 2 ;;
    --idle-mode) idle_mode="${2:?missing idle mode}"; shift 2 ;;
    --idle-seconds) idle_seconds="${2:?missing idle seconds}"; shift 2 ;;
    --idle-only) idle_only=true; shift ;;
    --restart) do_restart=true; shift ;;
    --dry-run) dry_run=true; shift ;;
    -h|--help) usage; exit 0 ;;
    *) echo "unknown option: $1" >&2; usage >&2; exit 64 ;;
  esac
done

if [[ -z "$unix_user" || ! "$unix_user" =~ ^hosted-[a-z0-9][a-z0-9-]{0,24}$ ]]; then
  echo "--unix must look like hosted-<key>" >&2
  exit 64
fi

env_file="${env_dir}/${unix_user}.env"
if "$idle_only"; then
  if [[ -z "$idle_mode" || -n "$session$assurance$bind$waiver$chrome_restart$cooldown" ]]; then
    echo "--idle-only requires explicit --idle-mode and excludes other policy changes" >&2
    exit 64
  fi
  if [[ ! -f "$env_file" || -L "$env_file" || ! -r "$env_file" ]]; then
    echo "idle-only requires a readable existing regular workspace configuration" >&2
    exit 66
  fi
  # Do not silently interpret a complex or duplicate systemd assignment as absent.
  for key in HOSTED_BROWSER_IDLE_MODE HOSTED_BROWSER_IDLE_SECONDS HOSTED_CHROME_RESTART HOSTED_BROWSER_LOAD_EXTENSION; do
    count="$(grep -Ec "^[[:space:]]*$key[[:space:]]*=" "$env_file" || true)"
    plain="$(grep -c "^$key=" "$env_file" || true)"
    if ((count > 1 || count != plain)); then
      echo "ambiguous workspace policy assignment: $key" >&2
      exit 65
    fi
  done
fi

read_env() {
  local key="$1" default="$2"
  if [[ -f "$env_file" ]]; then
    local value
    value="$(sed -n "s/^${key}=//p" "$env_file" | head -n 1)"
    if [[ -n "$value" ]]; then
      printf '%s' "$value"
      return
    fi
  fi
  printf '%s' "$default"
}

session="$(printf '%s' "${session:-$(read_env HOSTED_SESSION kiosk)}" | tr '[:upper:]' '[:lower:]')"
assurance="$(printf '%s' "${assurance:-$(read_env HOSTED_ASSURANCE lab-sesame)}" | tr '[:upper:]' '[:lower:]')"
bind="$(printf '%s' "${bind:-$(read_env HOSTED_BIND public)}" | tr '[:upper:]' '[:lower:]')"
waiver="$(printf '%s' "${waiver:-$(read_env HOSTED_ASSURANCE_WAIVER none)}" | tr '[:upper:]' '[:lower:]')"
chrome_restart="$(printf '%s' "${chrome_restart:-$(read_env HOSTED_CHROME_RESTART on-exit)}" | tr '[:upper:]' '[:lower:]')"
cooldown="$(printf '%s' "${cooldown:-$(read_env HOSTED_CHROME_COOLDOWN_SECONDS 5)}")"
[[ -z "$waiver" ]] && waiver='none'

if [[ "$chrome_restart" != on-exit && "$chrome_restart" != off ]]; then
  echo "--chrome-restart must be on-exit or off" >&2
  exit 64
fi
if [[ ! "$cooldown" =~ ^[0-9]+$ ]] || ((cooldown < 1 || cooldown > 300)); then
  echo "--cooldown must be 1..300 seconds" >&2
  exit 64
fi

if ! "$idle_only" && ! bash "$policy" check --session "$session" --assurance "$assurance" --bind "$bind" --waiver "$waiver" --host-admin never; then
  exit 75
fi

display="$(read_env HOSTED_BROWSER_DISPLAY 1)"
start_url="$(read_env HOSTED_BROWSER_START_URL https://www.google.com/)"
rfb_port="$(read_env HOSTED_BROWSER_RFB_PORT $((5900 + display)))"
browser_binary="$(read_env HOSTED_BROWSER_BINARY "")"
max_crash_streak="$(read_env HOSTED_BROWSER_MAX_CRASH_STREAK 5)"
load_extension="$(read_env HOSTED_BROWSER_LOAD_EXTENSION "")"

previous_idle_mode="$(read_env HOSTED_BROWSER_IDLE_MODE disabled)"
if [[ -z "$idle_mode" ]]; then
  idle_mode="$previous_idle_mode"
fi
if [[ -z "$idle_seconds" ]]; then
  if [[ "$idle_mode" == disabled ]]; then
    idle_seconds=0
  elif [[ "$previous_idle_mode" == human-only ]]; then
    idle_seconds="$(read_env HOSTED_BROWSER_IDLE_SECONDS 1800)"
  else
    idle_seconds=1800
  fi
fi
if [[ "$idle_mode" == disabled ]]; then
  if [[ "$idle_seconds" != 0 ]]; then
    echo "disabled idle policy requires zero seconds" >&2
    exit 64
  fi
elif [[ "$idle_mode" == human-only ]]; then
  if ! [[ "$idle_seconds" =~ ^[1-9][0-9]{0,5}$ ]]; then
    echo "human-only idle seconds must be 1..999999" >&2
    exit 64
  fi
  if [[ "$chrome_restart" != on-exit || -n "$load_extension" ]]; then
    echo "human-only dormancy requires on-exit restart and no configured automation extension" >&2
    exit 75
  fi
else
  echo "--idle-mode must be disabled or human-only" >&2
  exit 64
fi


plan() { printf '[plan] %s\n' "$*"; }

if "$idle_only"; then
  if "$dry_run"; then
    plan "change only idle policy of ${unix_user}: idle_mode=${idle_mode} idle_seconds=${idle_seconds}"
    "$do_restart" && plan "systemctl restart hosted-browser@${unix_user}.service"
    exit 0
  fi
  if [[ "$(id -u)" -ne 0 ]]; then
    echo "run as root (for example: sudo $0 ...)" >&2
    exit 77
  fi
  # Preserve the existing access policy, private fields, ownership and mode.
  # Atomic replacement in the same directory; no credential reads or logging.
  before="$(sha256sum "$env_file")"
  tmp="$(mktemp "${env_dir}/.idle-policy.XXXXXX")"
  trap 'rm -f "$tmp"' EXIT
  awk '!/^HOSTED_BROWSER_IDLE_(MODE|SECONDS)=/' "$env_file" > "$tmp"
  printf '%s\n' "HOSTED_BROWSER_IDLE_MODE=${idle_mode}" "HOSTED_BROWSER_IDLE_SECONDS=${idle_seconds}" >> "$tmp"
  chown --reference="$env_file" "$tmp"
  chmod --reference="$env_file" "$tmp"
  if [[ "$before" != "$(sha256sum "$env_file")" ]]; then
    echo "workspace configuration changed concurrently; retry after review" >&2
    exit 73
  fi
  mv -T "$tmp" "$env_file"
  printf 'Configured idle policy only: %s mode=%s seconds=%s\n' "$unix_user" "$idle_mode" "$idle_seconds"
  if "$do_restart"; then
    systemctl restart "hosted-browser@${unix_user}.service"
  fi
  exit 0
fi


if "$dry_run"; then
  plan "write ${env_file} session=${session} assurance=${assurance} bind=${bind} waiver=${waiver} chrome_restart=${chrome_restart} cooldown=${cooldown} idle_mode=${idle_mode} idle_seconds=${idle_seconds}"
  "$do_restart" && plan "systemctl restart hosted-browser@${unix_user}.service"
  exit 0
fi

if [[ "$(id -u)" -ne 0 ]]; then
  echo "run as root (for example: sudo $0 ...)" >&2
  exit 77
fi

install -d -o root -g root -m 0755 "$env_dir"
tmp="$(mktemp)"
trap 'rm -f "$tmp"' EXIT
{
  printf '%s\n' \
    "HOSTED_BROWSER_DISPLAY=${display}" \
    "HOSTED_BROWSER_START_URL=${start_url}" \
    "HOSTED_BROWSER_RFB_PORT=${rfb_port}" \
    "HOSTED_SESSION=${session}" \
    "HOSTED_ASSURANCE=${assurance}" \
    "HOSTED_BIND=${bind}" \
    "HOSTED_ASSURANCE_WAIVER=${waiver}" \
    "HOSTED_CHROME_RESTART=${chrome_restart}" \
    "HOSTED_CHROME_COOLDOWN_SECONDS=${cooldown}" \
    "HOSTED_BROWSER_MAX_CRASH_STREAK=${max_crash_streak}" \
    "HOSTED_BROWSER_IDLE_MODE=${idle_mode}" \
    "HOSTED_BROWSER_IDLE_SECONDS=${idle_seconds}"
  if [[ -n "$browser_binary" ]]; then
    printf 'HOSTED_BROWSER_BINARY=%s\n' "$browser_binary"
  fi
  if [[ -n "$load_extension" ]]; then
    printf 'HOSTED_BROWSER_LOAD_EXTENSION=%s\n' "$load_extension"
  fi
} > "$tmp"
# Preserve unrelated, possibly private root-owned configuration keys; the
# historical writer silently discarded them at every successful update.
# Never source the existing file or print its contents to stdout.
if [[ -f "$env_file" ]]; then
  while IFS= read -r original || [[ -n "$original" ]]; do
    case "$original" in
      HOSTED_BROWSER_DISPLAY=*|HOSTED_BROWSER_START_URL=*|HOSTED_BROWSER_RFB_PORT=*|HOSTED_SESSION=*|HOSTED_ASSURANCE=*|HOSTED_BIND=*|HOSTED_ASSURANCE_WAIVER=*|HOSTED_CHROME_RESTART=*|HOSTED_CHROME_COOLDOWN_SECONDS=*|HOSTED_BROWSER_MAX_CRASH_STREAK=*|HOSTED_BROWSER_BINARY=*|HOSTED_BROWSER_LOAD_EXTENSION=*|HOSTED_BROWSER_IDLE_MODE=*|HOSTED_BROWSER_IDLE_SECONDS=*)
        ;;
      *) printf '%s\n' "$original" >> "$tmp" ;;
    esac
  done < "$env_file"
fi
install -o root -g root -m 0640 "$tmp" "$env_file"

if "$do_restart"; then
  systemctl restart "hosted-browser@${unix_user}.service"
fi

printf 'Configured %s: session=%s assurance=%s bind=%s waiver=%s idle_mode=%s idle_seconds=%s\n' \
  "$unix_user" "$session" "$assurance" "$bind" "$waiver" "$idle_mode" "$idle_seconds"
