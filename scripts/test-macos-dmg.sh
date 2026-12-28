#!/usr/bin/env bash
set -euo pipefail

DMG="$1"
SOURCE="${ARARA_CODE_SOURCE:-$(dirname "$0")/../../arara-code}"
WORK="$(mktemp -d "/private/tmp/arara-vibes-dmg-test.XXXXXX")"
MOUNT="$WORK/mount"
APP="$WORK/Applications/Arara Vibes.app"
APP_PID=""
cleanup() {
  if [[ -n "$APP_PID" ]]; then kill "$APP_PID" 2>/dev/null || true; wait "$APP_PID" 2>/dev/null || true; fi
  if mount | grep -Fq " on $MOUNT "; then hdiutil detach "$MOUNT"; fi
  /bin/rm -rf "$WORK"
}
trap cleanup EXIT
hdiutil verify "$DMG"
mkdir -p "$MOUNT" "$WORK/Applications"
hdiutil attach -readonly -nobrowse -noautoopen -mountpoint "$MOUNT" "$DMG"
test "$(readlink "$MOUNT/Applications")" = /Applications
python3 "$SOURCE/scripts/macos-dmg.py" check "$MOUNT"
ditto "$MOUNT/Arara Vibes.app" "$APP"
hdiutil detach "$MOUNT"
codesign --verify --strict --deep "$APP"
EXECUTABLE="$(/usr/libexec/PlistBuddy -c 'Print :CFBundleExecutable' "$APP/Contents/Info.plist")"
test "$(/usr/libexec/PlistBuddy -c 'Print :CFBundleIdentifier' "$APP/Contents/Info.plist")" = br.app.code.arara.vibes
lipo "$APP/Contents/MacOS/$EXECUTABLE" -verify_arch "$(uname -m)"
env -u ELECTRON_RUN_AS_NODE ARARA_VIBES_DISABLE_UPDATES=1 "$APP/Contents/MacOS/$EXECUTABLE" --smoke-test > "$WORK/smoke.log" 2>&1 &
APP_PID=$!
for attempt in {1..60}; do
  if ! kill -0 "$APP_PID" 2>/dev/null; then
    STATUS=0
    wait "$APP_PID" || STATUS=$?
    APP_PID=""
    cat "$WORK/smoke.log"
    if [[ "$STATUS" -eq 0 ]] && grep -Fq 'PASS: Arara Vibes rendered with CSS, isolated renderer and working window controls' "$WORK/smoke.log"; then
      echo "PASS: Arara Vibes DMG mounted, installed and started on $(uname -m)"
      exit 0
    fi
    break
  fi
  sleep 1
done
cat "$WORK/smoke.log"
echo "FAIL: installed Arara Vibes did not complete the smoke test" >&2
exit 1
