#!/usr/bin/env bash
# Build the assignment phone app. It installs beside the production app and sends scans only to
# the assignment server. Works in a temporary copy, so mobile/.env and the production APK stay as they are.
# Usage: ./build_assignment_apk.sh https://<assignment-address> [output.apk]
set -euo pipefail
URL="${1:?give the assignment address}"; URL="${URL%/}"
OUT="${2:-$HOME/Downloads/bigwarn-assignment.apk}"
SRC="$(cd "$(dirname "$0")" && pwd)"
MIN_FREE_MB=350
free_mb() { df -m "$SRC" | awk 'NR==2 {print $4}'; }

curl -fsS -m 15 "$URL/api/v1/health" >/dev/null || { echo "STOPPED: $URL does not answer." >&2; exit 1; }
if [[ -f "$SRC/.env" ]] && grep -qF "$URL" "$SRC/.env"; then echo "STOPPED: that is the production address." >&2; exit 1; fi

if [[ -s "$HOME/.nvm/nvm.sh" ]]; then source "$HOME/.nvm/nvm.sh"; nvm use 22 >/dev/null || true; fi
export JAVA_HOME="${JAVA17_HOME:-/opt/homebrew/opt/openjdk@17/libexec/openjdk.jdk/Contents/Home}"
export ANDROID_HOME="${ANDROID_HOME:-$HOME/Library/Android/sdk}"
export PATH="$JAVA_HOME/bin:$PATH"

WORK="$(mktemp -d "${TMPDIR:-/tmp}/bigwarn-assignment.XXXXXX")"
trap 'rm -rf "$WORK"' EXIT
cp -Rc "$SRC" "$WORK/mobile"          # APFS clone: takes almost no space
cd "$WORK/mobile"
rm -rf android/app/build android/app/.cxx android/build
TOKEN="$(sed -n 's/^EXPO_PUBLIC_BIGWARN_FEED_TOKEN=//p' "$SRC/.env" | tail -n 1)"
printf 'EXPO_PUBLIC_BIGWARN_FEED_URL=%s\nEXPO_PUBLIC_BIGWARN_FEED_TOKEN=%s\n' "$URL" "$TOKEN" > .env
export EXPO_PUBLIC_BIGWARN_FEED_URL="$URL" EXPO_PUBLIC_BIGWARN_FEED_TOKEN="$TOKEN"
mkdir "$WORK/tmp"; export TMPDIR="$WORK/tmp"   # fresh Metro cache, so an old address cannot be reused
sed -i '' "s/applicationId 'com.bigwarn.edge'/applicationId 'com.bigwarn.edge.assignment'/" android/app/build.gradle
sed -i '' 's#<string name="app_name">BigWarn</string>#<string name="app_name">BigWarn Study</string>#' android/app/src/main/res/values/strings.xml
grep -q "com.bigwarn.edge.assignment" android/app/build.gradle

cd android
./gradlew assembleRelease --no-daemon -PreactNativeArchitectures=arm64-v8a & BUILD=$!
while kill -0 $BUILD 2>/dev/null; do
  if (( $(free_mb) < MIN_FREE_MB )); then
    pkill -P $BUILD 2>/dev/null || true; kill $BUILD 2>/dev/null || true
    echo "STOPPED: less than $MIN_FREE_MB MB of disk left. Free some space and run again." >&2; exit 1
  fi
  sleep 3
done
wait $BUILD

APK=app/build/outputs/apk/release/app-release.apk
# Extract first: with pipefail, "unzip | grep -q" fails when grep finds the text and stops reading.
unzip -p "$APK" assets/index.android.bundle > "$WORK/bundle"
if ! grep -aqF "$URL" "$WORK/bundle"; then
  echo "STOPPED: the app does not contain the assignment address. Addresses found:" >&2
  { grep -aoE 'https://[a-z0-9-]+\.trycloudflare\.com' "$WORK/bundle" | sort -u >&2; } || true
  exit 1
fi
cp "$APK" "$OUT"
echo "Done: $OUT"
