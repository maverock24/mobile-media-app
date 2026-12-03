#!/usr/bin/env bash
# HITL loop: reproduce/verify the YouTube -> file save on a device.
#
# The download is native, so it cannot be reproduced in the sandbox. This drives
# you through the repro on the device and captures the three things that identify
# the outcome:
#   1. the `YoutubeAudio` plugin's own log lines (one per range window),
#   2. logcat around a failure (FATAL EXCEPTION / OOM / chromium),
#   3. the crash breadcrumb the app shows on the next launch (which step died).
#
# Usage:
#   ./scripts/hitl-youtube-save.sh            # capture only (APK already installed)
#   ./scripts/hitl-youtube-save.sh --build    # sync + install the current build first
set -u

BUILD=0
[ "${1:-}" = "--build" ] && BUILD=1

log() { echo "[yt-save] $*"; }
die() { echo "[yt-save] ERROR: $*" >&2; exit 1; }

command -v adb >/dev/null 2>&1 || die "adb not on PATH"
adb get-state >/dev/null 2>&1 || die "no device connected (check: adb devices)"

cd "$(dirname "$0")/.."

if [ "$BUILD" = "1" ]; then
  log "Building mobile bundle and syncing into android/ ..."
  pnpm cap:sync:android || die "cap:sync:android failed"
  log "Installing the debug APK ..."
  (cd android && ./gradlew installDebug) || die "gradlew installDebug failed"
fi

log "Make sure the app under test is the current build (use --build otherwise)."
echo ""
log "Reproduce on the phone:"
log "  1. Open the YouTube tab, search or open Favourites."
log "  2. Tap the download icon on a track."
log "  3. Pick a folder."
log "  4. Wait. It either finishes, errors, or the app dies."

adb logcat -c
log "logcat cleared at $(date +%H:%M:%S)."
read -r -p "[yt-save] Press ENTER when you have reproduced the save (finished, errored, or crashed)... "

echo ""
echo "=== the plugin's own lines (one per range window) ==="
adb logcat -d 2>/dev/null | grep -E "YoutubeAudio" | tail -40

echo ""
echo "=== crash buffer ==="
adb logcat -b crash -d 2>/dev/null | tail -80

echo ""
echo "=== main log (filtered) ==="
adb logcat -d 2>/dev/null | grep -Ei "AndroidRuntime|FATAL|OutOfMemory|lowmemory|lmkd|ANR|YoutubeAudio|chromium.*(ERROR|youtube-save|Uncaught)" | tail -120

echo ""
echo "=== app process death / memory ==="
adb logcat -d 2>/dev/null | grep -Ei "mobilemediaapp|ActivityManager.*(died|killed|Killing)" | tail -40

echo ""
read -r -p "[yt-save] Reopen the app: what did the warning toast say? (or 'none'): " TOAST
read -r -p "[yt-save] Does the file exist in the picked folder, and does it play? (yes/no/unknown): " FILE

printf '\n--- Captured ---\n'
printf 'TOAST=%s\n' "$TOAST"
printf 'FILE_ON_DISK=%s\n' "$FILE"
echo ""
echo "=== Interpretation ==="
echo " - The first YoutubeAudio line reports 'expected=<bytes> urlRange=<value>'."
echo "   urlRange=none means YouTube handed out the whole stream, so a partial"
echo "   response is not possible and the fault is elsewhere."
echo " - A window line repeating at the same offset is the retry path working."
echo "   'gave up at byte N after 3 attempts' names the byte the stream stalled on."
echo " - 'downloaded N of M bytes' means YouTube ended the stream early."
echo " - OutOfMemory / lowmemorykiller + no FATAL  => memory kill (name the process)."
echo " - chromium ... [ERROR] / youtube-save        => JS-side fault, read the message."
echo " - Toast names a phase and there is no crash  => that step threw; share the line."
log "Redact tokens (Drive/Google) before sharing. Done."
