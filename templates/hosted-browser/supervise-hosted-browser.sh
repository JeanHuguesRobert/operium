#!/usr/bin/env bash
# Supervises one hosted-browser executable. Does not start KasmVNC or Openbox.
# Logs start/exit/backoff to a file the workspace user can read.
# Google Chrome is last-resort only; this FractaNode uses Brave (or Chromium).

set -u

LOG_FILE="${HOSTED_BROWSER_SUPERVISOR_LOG:-${HOME}/.hosted-browser/supervisor.log}"
PROFILE_DIR="${HOSTED_BROWSER_PROFILE_DIR:-${HOME}/.hosted-browser/chromium-profile}"
START_URL="${HOSTED_BROWSER_START_URL:-https://chatgpt.com}"
CDP_PORT="${HOSTED_BROWSER_CDP_PORT:-9223}"
COOLDOWN="${HOSTED_CHROME_COOLDOWN_SECONDS:-5}"
RESTART="${HOSTED_CHROME_RESTART:-on-exit}"
HEALTHY_SECONDS="${HOSTED_BROWSER_HEALTHY_SECONDS:-45}"
MAX_BACKOFF_MULT="${HOSTED_BROWSER_BACKOFF_CAP:-8}"
MAX_RUNS="${HOSTED_SUPERVISE_MAX_RUNS:-0}"
MAX_CRASH_STREAK="${HOSTED_BROWSER_MAX_CRASH_STREAK:-5}"
CLEAR_LOCKS="${HOSTED_BROWSER_CLEAR_LOCKS:-always}"
PID_FILE="${HOSTED_BROWSER_SUPERVISOR_PID:-${HOME}/.hosted-browser/supervisor.pid}"

# Opt-in only: dedicated human sessions, without an automation extension.
# An established connection is a conservative activity signal, not proof
# of keyboard activity. Unknown observations must not cause an idle close.
IDLE_SECONDS="${HOSTED_BROWSER_IDLE_SECONDS:-0}"
IDLE_MODE="${HOSTED_BROWSER_IDLE_MODE:-disabled}"
IDLE_POLL="${HOSTED_BROWSER_IDLE_POLL_SECONDS:-5}"
VNC_PORT="${HOSTED_BROWSER_VNC_PORT:-}"
RFB_PORT="${HOSTED_BROWSER_RFB_PORT:-}"
idle_enabled=0
restore_session=0
sleep_requested=0
DORMANT_FILE="${PROFILE_DIR}/.operium-dormant"

mkdir -p "$(dirname "$LOG_FILE")" "$PROFILE_DIR"

if ! [[ "${COOLDOWN}" =~ ^[0-9]+$ ]] || ((COOLDOWN < 1)); then
  COOLDOWN=5
fi
if ! [[ "${HEALTHY_SECONDS}" =~ ^[0-9]+$ ]]; then
  HEALTHY_SECONDS=45
fi
if ! [[ "${MAX_CRASH_STREAK}" =~ ^[0-9]+$ ]] || ((MAX_CRASH_STREAK < 1)); then
  MAX_CRASH_STREAK=5
fi

rotate_log() {
  if [[ -f "$LOG_FILE" ]]; then
    local bytes
    bytes="$(wc -c < "$LOG_FILE" 2>/dev/null || echo 0)"
    if ((bytes > 524288)); then
      tail -n 400 "$LOG_FILE" > "${LOG_FILE}.tmp" && mv "${LOG_FILE}.tmp" "$LOG_FILE"
    fi
  fi
}

log_event() {
  local line
  line="$(date -u +%Y-%m-%dT%H:%M:%SZ) $*"
  rotate_log
  printf '%s\n' "$line" >> "$LOG_FILE" || true
  logger -t hosted-browser-supervisor -- "$line" 2>/dev/null || true
}

resolve_browser() {
  if [[ -n "${HOSTED_BROWSER_BINARY:-}" && -x "${HOSTED_BROWSER_BINARY}" ]]; then
    printf '%s' "${HOSTED_BROWSER_BINARY}"
    return 0
  fi
  local candidate
  for candidate in /usr/bin/brave-browser /usr/bin/chromium-browser /usr/bin/chromium; do
    if [[ -x "$candidate" ]]; then
      printf '%s' "$candidate"
      return 0
    fi
  done
  if [[ -x /usr/bin/google-chrome ]]; then
    printf '%s' /usr/bin/google-chrome
    return 0
  fi
  return 1
}

clear_profile_locks() {
  rm -f \
    "${PROFILE_DIR}/SingletonLock" \
    "${PROFILE_DIR}/SingletonSocket" \
    "${PROFILE_DIR}/SingletonCookie" \
    "${PROFILE_DIR}/Default/lockfile" \
    "${PROFILE_DIR}/lockfile" 2>/dev/null || true
}

requested_exit() {
  case "$1" in
    0|129|130|143) return 0 ;;
    *) return 1 ;;
  esac
}

CLOSE_JS="${HOME}/.hosted-browser/graceful-close-hosted-browser.js"
if [[ ! -f "$CLOSE_JS" ]]; then
  CLOSE_JS="/opt/operium/bin/graceful-close-hosted-browser.js"
fi

mark_profile_clean() {
  if command -v node >/dev/null 2>&1 && [[ -f "$CLOSE_JS" ]]; then
    node "$CLOSE_JS" --mark-clean "$PROFILE_DIR" >>"$LOG_FILE" 2>&1 || log_event "event=mark_clean_failed"
  fi
}

valid_port() {
  [[ "$1" =~ ^[1-9][0-9]{0,4}$ ]] && (( $1 <= 65535 ))
}

if [[ "$IDLE_MODE" == human-only && "$IDLE_SECONDS" =~ ^[1-9][0-9]{0,5}$ &&
      "$IDLE_POLL" =~ ^[1-9][0-9]?$ && "$RESTART" == on-exit &&
      -z "${HOSTED_BROWSER_LOAD_EXTENSION:-}" && -f "$CLOSE_JS" ]] &&
   valid_port "$VNC_PORT" && valid_port "$RFB_PORT" && valid_port "$CDP_PORT" &&
   command -v ss >/dev/null && command -v flock >/dev/null && command -v node >/dev/null; then
  idle_enabled=1
  # The Openbox launch menu must not create another supervisor while dormant.
  exec 9>"${PID_FILE}.lock"
  flock -n 9 || exit 0
  # Preserve an existing saved session also after a supervisor/service
  # restart; a genuinely new profile still gets its configured start URL.
  if [[ -d "$PROFILE_DIR/Default/Sessions" ]] &&
     compgen -G "$PROFILE_DIR/Default/Sessions/Session_*" >/dev/null; then
    restore_session=1
  fi
elif [[ "$IDLE_MODE" != disabled || "$IDLE_SECONDS" != 0 ]]; then
  log_event "event=idle_disabled reason=unsupported_or_unverified_policy"
fi

activity_probe() {
  local connected
  connected="$(ss -Htn state established "( sport = :$VNC_PORT or sport = :$RFB_PORT or sport = :$CDP_PORT )" 2>/dev/null)" || return 2
  [[ -n "$connected" ]]
}

run_with_idle() {
  local browser_pid idle_since rc exit_code
  sleep_requested=0
  "$@" 9>&- &
  browser_pid=$!
  idle_since=$SECONDS
  while kill -0 "$browser_pid" 2>/dev/null; do
    if activity_probe; then
      idle_since=$SECONDS
    else
      rc=$?
      if ((rc != 1)); then
        idle_since=$SECONDS
      elif ((sleep_requested == 0 && SECONDS - idle_since >= IDLE_SECONDS)); then
        # Recheck just before closing. Never fall back to killing a browser
        # on the idle path. A new connection can cause an immediate wake.
        if activity_probe; then
          idle_since=$SECONDS
        elif [[ $? == 1 ]]; then
          log_event "event=idle_close_requested"
          if node "$CLOSE_JS" "$CDP_PORT" 9>&- >>"$LOG_FILE" 2>&1; then
            sleep_requested=1
          else
            log_event "event=idle_close_failed"
          fi
          idle_since=$SECONDS
        else
          idle_since=$SECONDS
        fi
      fi
    fi
    sleep "$IDLE_POLL" 9>&-
  done
  wait "$browser_pid"
  exit_code=$?
  return "$exit_code"
}

wait_for_wake() {
  local active_samples=0 rc
  log_event "event=dormant"
  while true; do
    if activity_probe; then
      active_samples=$((active_samples + 1))
      # Avoid waking on a single short-lived HTTP health probe.
      if ((active_samples >= 2)); then
        log_event "event=wake reason=connection"
        return
      fi
    else
      rc=$?
      active_samples=0
      if ((rc != 1)); then
        log_event "event=wake reason=activity_unknown"
        return
      fi
    fi
    sleep "$IDLE_POLL" 9>&-
  done
}

# The durable marker belongs to this profile, not to the supervisor PID.
# Write only after normal browser exit. A wake is acknowledged before
# launching; a subsequent crash is handled by the normal restart policy.
record_dormant() {
  local tmp
  tmp="$(mktemp "${DORMANT_FILE}.XXXXXX")" || return 1
  if ! printf '%s\n' 'operium-dormant-v1' > "$tmp" ||
     ! mv -f -- "$tmp" "$DORMANT_FILE"; then
    rm -f -- "$tmp"
    return 1
  fi
}
resume_dormant() {
  wait_for_wake
  if ! rm -f -- "$DORMANT_FILE"; then
    log_event "event=dormant_marker_clear_failed"
    return 1
  fi
  restore_session=1
}

printf '%s\n' "$$" > "$PID_FILE"
trap 'rm -f "$PID_FILE"' EXIT

BROWSER_BIN="$(resolve_browser || true)"
if [[ -z "$BROWSER_BIN" ]]; then
  log_event "event=fatal reason=no_browser_binary"
  exit 69
fi

log_event "event=supervisor_start binary=${BROWSER_BIN} profile=${PROFILE_DIR} cdp=${CDP_PORT} restart=${RESTART} cooldown=${COOLDOWN}s healthy_after=${HEALTHY_SECONDS}s max_crash_streak=${MAX_CRASH_STREAK}"

streak=0
run=0
last_was_crash=1

# A service/package restart is not human demand, even if the previous
# shutdown interrupted an active browser before it recorded dormancy.
# Never apply this policy to mixed automation workspaces or a running browser.
if ((idle_enabled)) && ! pgrep -u "$(id -u)" -f -- "--user-data-dir=${PROFILE_DIR}" >/dev/null 2>&1; then
  if [[ -f "$DORMANT_FILE" && ! -L "$DORMANT_FILE" ]] &&
     [[ "$(cat -- "$DORMANT_FILE" 2>/dev/null)" == operium-dormant-v1 ]]; then
    log_event "event=dormant_restored"
    resume_dormant || exit 74
  else
    # Do not fabricate a normal-exit marker. Existing saved sessions are
    # detected above; a new profile still opens its configured start URL.
    log_event "event=cold_start_wait"
    wait_for_wake
  fi
fi

while true; do
  run=$((run + 1))
  if ((MAX_RUNS > 0 && run > MAX_RUNS)); then
    log_event "event=stop reason=max_runs runs=${MAX_RUNS}"
    exit 0
  fi
  if pgrep -u "$(id -u)" -f -- "--user-data-dir=${PROFILE_DIR}" >/dev/null 2>&1; then
    log_event "event=skip_start reason=profile_in_use"
    sleep "$COOLDOWN"
    continue
  fi
  if [[ "$CLEAR_LOCKS" == always ]] || [[ "$CLEAR_LOCKS" == on-crash && "$last_was_crash" == 1 ]]; then
    clear_profile_locks
    log_event "event=clear_locks profile=${PROFILE_DIR}"
  fi
  mark_profile_clean

  log_event "event=start run=${run} streak=${streak} binary=${BROWSER_BIN}"
  start_ts="$(date +%s)"
  extra_args=()
  if [[ -n "${HOSTED_BROWSER_LOAD_EXTENSION:-}" && -d "${HOSTED_BROWSER_LOAD_EXTENSION}" ]]; then
    extra_args+=(
      --disable-features=DisableLoadExtensionCommandLineSwitch
      --load-extension="${HOSTED_BROWSER_LOAD_EXTENSION}"
      --silent-debugger-extension-api
    )
    log_event "event=load_extension path=${HOSTED_BROWSER_LOAD_EXTENSION}"
  fi
  launch_target=("$START_URL")
  if ((restore_session)); then
    launch_target=(--restore-last-session)
  fi
  browser_args=(
    --user-data-dir="${PROFILE_DIR}" \
    --no-first-run \
    --no-default-browser-check \
    --remote-debugging-address=127.0.0.1 \
    --remote-debugging-port="${CDP_PORT}" \
    --disable-dev-shm-usage \
    --disable-gpu \
    --window-size=1920,1080 \
    --window-position=0,0 \
    "${extra_args[@]}" \
    "${launch_target[@]}"
  )
  if ((idle_enabled)); then
    run_with_idle "$BROWSER_BIN" "${browser_args[@]}"
  else
    "$BROWSER_BIN" "${browser_args[@]}"
  fi
  code=$?
  end_ts="$(date +%s)"
  duration=$((end_ts - start_ts))
  if ((duration < 0)); then duration=0; fi

  if requested_exit "$code"; then
    streak=0
    last_was_crash=0
    crash=0
    sleep_s=2
    mark_profile_clean
  elif ((duration >= HEALTHY_SECONDS)); then
    streak=0
    last_was_crash=0
    crash=0
    sleep_s=$COOLDOWN
  else
    streak=$((streak + 1))
    last_was_crash=1
    crash=1
    sleep_s=0
  fi

  if [[ "$RESTART" == on-exit && "$crash" == 1 ]]; then
    mult="$streak"
    if ((mult < 1)); then mult=1; fi
    if ((mult > MAX_BACKOFF_MULT)); then mult=$MAX_BACKOFF_MULT; fi
    sleep_s=$((COOLDOWN * mult))
  fi

  log_event "event=exit run=${run} code=${code} duration_s=${duration} crash=${crash} streak=${streak} next_sleep_s=${sleep_s}"

  if ((idle_enabled && sleep_requested == 1 && code == 0)); then
    if ! record_dormant; then
      log_event "event=dormant_marker_write_failed"
    fi
    resume_dormant || exit 74
    continue
  fi

  if [[ "$RESTART" != on-exit ]]; then
    log_event "event=stop reason=restart_off code=${code}"
    exit "$code"
  fi
  if ((streak >= MAX_CRASH_STREAK)); then
    log_event "event=stop reason=crash_streak streak=${streak} max=${MAX_CRASH_STREAK}"
    exit 0
  fi
  sleep "$sleep_s"
done
