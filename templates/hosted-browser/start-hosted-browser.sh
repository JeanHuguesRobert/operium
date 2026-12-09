#!/usr/bin/env bash
set -euo pipefail

# start-hosted-browser.sh
# KasmVNC + Chrome. Session mode comes from the workspace env (issue #49):
#   HOSTED_SESSION=kiosk|desktop
# Chrome is never the X session process (no exec), so kiosk can restart it
# and desktop can keep Openbox when Chrome exits.

USER_ID="${1:-hosted-user}"
DISPLAY_NUM="${2:-${HOSTED_BROWSER_DISPLAY:-1}}"
HOME_DIR="/home/${USER_ID}"
USER_DATA_DIR="${HOME_DIR}/.hosted-browser/chromium-profile"
PASSWD_FILE="${HOME_DIR}/.kasmpasswd"
START_URL="${HOSTED_BROWSER_START_URL:-https://chatgpt.com}"
SESSION_MODE="$(printf '%s' "${HOSTED_SESSION:-kiosk}" | tr '[:upper:]' '[:lower:]')"
CHROME_RESTART="$(printf '%s' "${HOSTED_CHROME_RESTART:-on-exit}" | tr '[:upper:]' '[:lower:]')"
COOLDOWN="${HOSTED_CHROME_COOLDOWN_SECONDS:-5}"
TEMPLATE_DIR="${HOSTED_BROWSER_TEMPLATE_DIR:-/opt/operium/templates/hosted-browser}"

if ! [[ "${USER_ID}" =~ ^hosted-[a-z0-9]+$ ]]; then
  echo "[hosted-browser] invalid workspace Unix key" >&2
  exit 64
fi
if ! [[ "${DISPLAY_NUM}" =~ ^([1-9]|[1-9][0-9])$ ]]; then
  echo "[hosted-browser] HOSTED_BROWSER_DISPLAY must be numeric" >&2
  exit 64
fi
VNC_PORT=$(( 8443 + DISPLAY_NUM ))
CDP_PORT=$(( 9222 + DISPLAY_NUM ))

if [[ "${SESSION_MODE}" != kiosk && "${SESSION_MODE}" != desktop ]]; then
  echo "[hosted-browser] HOSTED_SESSION must be kiosk or desktop" >&2
  exit 64
fi
if ! [[ "${COOLDOWN}" =~ ^[0-9]+$ ]] || ((COOLDOWN < 1 || COOLDOWN > 300)); then
  COOLDOWN=5
fi

mkdir -p "${USER_DATA_DIR}" "${HOME_DIR}/.vnc" "${HOME_DIR}/.config/openbox" "${HOME_DIR}/.hosted-browser"
chmod 700 "${HOME_DIR}/.hosted-browser"

if [ ! -f "${PASSWD_FILE}" ]; then
  echo "[hosted-browser] missing VNC password file: ${PASSWD_FILE}" >&2
  exit 78
fi
chmod 600 "${PASSWD_FILE}"

touch "${HOME_DIR}/.vnc/.de-was-selected"

# Fracta2 does not run Google Chrome; prefer an explicit env binary, then Brave, then Chromium.
BROWSER_BIN="${HOSTED_BROWSER_BINARY:-}"
if [[ -z "${BROWSER_BIN}" || ! -x "${BROWSER_BIN}" ]]; then
  BROWSER_BIN=""
  for candidate in /usr/bin/brave-browser /usr/bin/chromium-browser /usr/bin/chromium; do
    if [[ -x "$candidate" ]]; then
      BROWSER_BIN="$candidate"
      break
    fi
  done
fi
if [[ -z "${BROWSER_BIN}" ]]; then
  echo "[hosted-browser] no supported browser binary (set HOSTED_BROWSER_BINARY; Chrome is not used here)" >&2
  exit 69
fi

TERMINAL_BIN="xterm"
for candidate in x-terminal-emulator xterm xfce4-terminal lxterminal; do
  if command -v "$candidate" >/dev/null 2>&1; then
    TERMINAL_BIN="$(command -v "$candidate")"
    break
  fi
done

SUPERVISE_SRC="${TEMPLATE_DIR}/supervise-hosted-browser.sh"
if [[ ! -f "$SUPERVISE_SRC" ]]; then
  SUPERVISE_SRC="/opt/operium/bin/supervise-hosted-browser.sh"
fi
if [[ ! -f "$SUPERVISE_SRC" ]]; then
  SUPERVISE_SRC="$(cd "$(dirname "$0")" && pwd)/supervise-hosted-browser.sh"
fi
if [[ -f "$SUPERVISE_SRC" ]]; then
  install -m 0755 "$SUPERVISE_SRC" "${HOME_DIR}/.hosted-browser/supervise-hosted-browser.sh"
fi

# Shell-quote inherited env values before generating a runnable Bash file.
# Unquoted expansion here could turn a start URL into a command.
printf -v q_browser_bin '%q' "${BROWSER_BIN}"
printf -v q_profile_dir '%q' "${USER_DATA_DIR}"
printf -v q_start_url '%q' "${START_URL}"
printf -v q_cdp_port '%q' "${CDP_PORT}"
printf -v q_chrome_restart '%q' "${CHROME_RESTART}"
printf -v q_cooldown '%q' "${COOLDOWN}"
printf -v q_max_streak '%q' "${HOSTED_BROWSER_MAX_CRASH_STREAK:-5}"
printf -v q_supervisor_log '%q' "${HOME_DIR}/.hosted-browser/supervisor.log"
printf -v q_extension '%q' "${HOSTED_BROWSER_LOAD_EXTENSION:-}"
printf -v q_idle_seconds '%q' "${HOSTED_BROWSER_IDLE_SECONDS:-0}"
printf -v q_idle_mode '%q' "${HOSTED_BROWSER_IDLE_MODE:-disabled}"
printf -v q_vnc_port '%q' "${VNC_PORT}"
printf -v q_rfb_port '%q' "${HOSTED_BROWSER_RFB_PORT:-$((5900 + DISPLAY_NUM))}"

cat > "${HOME_DIR}/.hosted-browser/run-browser.sh" <<EOF
#!/usr/bin/env bash
export HOSTED_BROWSER_BINARY=${q_browser_bin}
export HOSTED_BROWSER_PROFILE_DIR=${q_profile_dir}
export HOSTED_BROWSER_START_URL=${q_start_url}
export HOSTED_BROWSER_CDP_PORT=${q_cdp_port}
export HOSTED_CHROME_RESTART=${q_chrome_restart}
export HOSTED_CHROME_COOLDOWN_SECONDS=${q_cooldown}
export HOSTED_BROWSER_MAX_CRASH_STREAK=${q_max_streak}
export HOSTED_BROWSER_SUPERVISOR_LOG=${q_supervisor_log}
export HOSTED_BROWSER_LOAD_EXTENSION=${q_extension}
export HOSTED_BROWSER_IDLE_SECONDS=${q_idle_seconds}
export HOSTED_BROWSER_IDLE_MODE=${q_idle_mode}
export HOSTED_BROWSER_VNC_PORT=${q_vnc_port}
export HOSTED_BROWSER_RFB_PORT=${q_rfb_port}
exec "${HOME_DIR}/.hosted-browser/supervise-hosted-browser.sh"
EOF
chmod +x "${HOME_DIR}/.hosted-browser/run-browser.sh"
# Keep the old name so the Openbox menu still works.
ln -sfn run-browser.sh "${HOME_DIR}/.hosted-browser/run-chrome.sh"

for helper in open-hosted-url.sh restart-hosted-browser.sh graceful-close-hosted-browser.js logout-hosted-session.sh; do
  helper_src="${TEMPLATE_DIR}/${helper}"
  if [[ ! -f "$helper_src" ]]; then
    helper_src="/opt/operium/bin/${helper}"
  fi
  if [[ -f "$helper_src" ]]; then
    install -m 0755 "$helper_src" "${HOME_DIR}/.hosted-browser/${helper}"
  fi
done
ln -sfn restart-hosted-browser.sh "${HOME_DIR}/.hosted-browser/restart-chrome.sh"

install_openbox_file() {
  local src_name="$1" dest="$2"
  local src="${TEMPLATE_DIR}/${src_name}"
  if [[ ! -f "$src" ]]; then
    src="/opt/operium/templates/hosted-browser/${src_name}"
  fi
  if [[ -f "$src" ]]; then
    sed -e "s|HOME_DIR|${HOME_DIR}|g" -e "s|TERMINAL_BIN|${TERMINAL_BIN}|g" "$src" > "$dest"
    return
  fi
  echo "[hosted-browser] missing Openbox template ${src_name}" >&2
}

if [[ "${SESSION_MODE}" == desktop ]]; then
  install_openbox_file openbox-desktop-menu.xml "${HOME_DIR}/.config/openbox/menu.xml"
  install_openbox_file openbox-desktop-rc.xml "${HOME_DIR}/.config/openbox/rc.xml"
else
  install_openbox_file openbox-kiosk-rc.xml "${HOME_DIR}/.config/openbox/rc.xml"
  rm -f "${HOME_DIR}/.config/openbox/menu.xml"
fi
cat > "${HOME_DIR}/.vnc/xstartup" <<EOF
#!/bin/sh
xrdb \$HOME/.Xresources 2>/dev/null || true
openbox &
ob_pid=\$!
"${HOME_DIR}/.hosted-browser/run-browser.sh" &
wait "\$ob_pid"
vncserver -kill "\$DISPLAY" >/dev/null 2>&1 || true
EOF
chmod +x "${HOME_DIR}/.vnc/xstartup"

echo "[hosted-browser] Killing any existing display :${DISPLAY_NUM}..."
/usr/bin/vncserver -kill ":${DISPLAY_NUM}" 2>/dev/null || true

echo "[hosted-browser] Starting KasmVNC on display :${DISPLAY_NUM} mode=${SESSION_MODE} browser=${BROWSER_BIN} (HTTP/WS port ${VNC_PORT}, CDP port ${CDP_PORT})..."
exec /usr/bin/vncserver -fg ":${DISPLAY_NUM}" \
  -geometry 1920x1080 \
  -depth 24 \
  -websocketPort "${VNC_PORT}" \
  -interface 127.0.0.1 \
  -PasswordFile "${PASSWD_FILE}"
