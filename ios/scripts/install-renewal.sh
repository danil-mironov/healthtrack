#!/bin/bash
# Installs the background job that keeps the iPhone app signed: launchd runs
# ios/scripts/renew.sh every 15 minutes while you are logged in on this Mac.
#
#   ios/scripts/install-renewal.sh [iphone-udid]   install or update (default: the connected iPhone)
#   ios/scripts/install-renewal.sh --status        when the signature expires, recent runs
#   ios/scripts/install-renewal.sh --uninstall     remove the job

set -euo pipefail

LABEL=io.github.ayopeepee.healthtrack.renew
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
SUPPORT="$HOME/Library/Application Support/HealthTrack"
LOGS="$HOME/Library/Logs/HealthTrack"
REPO="$(cd "$(dirname "$0")/../.." && pwd)"
DOMAIN="gui/$(id -u)"

case "${1:-}" in
  --uninstall)
    launchctl bootout "$DOMAIN/$LABEL" 2>/dev/null || true
    rm -f "$PLIST"
    if [ -e "$SUPPORT/src/.git" ]; then git -C "$REPO" worktree remove --force "$SUPPORT/src"; fi
    echo "Фоновое продление подписи отключено."
    exit 0
    ;;
  --status)
    echo "Подпись установленного приложения действует до: $(cat "$SUPPORT/installed-expiry" 2>/dev/null || echo 'неизвестно')"
    launchctl print "$DOMAIN/$LABEL" 2>/dev/null | grep -E '^\s*(state|runs|last exit code) =' || echo "Задача не загружена"
    tail -n 8 "$LOGS/renewal.log" 2>/dev/null || true
    exit 0
    ;;
esac

UDID="${1:-}"
if [ -z "$UDID" ]; then
  json=$(mktemp)
  xcrun devicectl list devices --json-output "$json" >/dev/null 2>&1
  UDID=$(/usr/bin/python3 - "$json" <<'PY'
import json, sys
for d in json.load(open(sys.argv[1])).get("result", {}).get("devices", []):
    hp, cp = d.get("hardwareProperties", {}), d.get("connectionProperties", {})
    if hp.get("reality") == "physical" and hp.get("deviceType") == "iPhone" and cp.get("transportType"):
        print(hp["udid"])
        break
PY
  )
  rm -f "$json"
  [ -n "$UDID" ] || { echo "Подключите iPhone к Mac или передайте его UDID аргументом" >&2; exit 1; }
fi

mkdir -p "$SUPPORT" "$LOGS" "$(dirname "$PLIST")"
cat >"$SUPPORT/renewal.conf" <<EOF
REPO="$REPO"
UDID="$UDID"
BUNDLE="io.github.ayopeepee.healthtrack"
RENEW_HOURS=48
EOF

# Start counting from the build installed from Xcode or ios/build last time
APP="$REPO/ios/build/Build/Products/Release-iphoneos/HealthTrack.app"
if [ ! -s "$SUPPORT/installed-expiry" ] && [ -f "$APP/embedded.mobileprovision" ]; then
  security cms -D -i "$APP/embedded.mobileprovision" | plutil -extract ExpirationDate raw -o - - >"$SUPPORT/installed-expiry"
fi

cat >"$PLIST" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>$LABEL</string>
  <key>ProgramArguments</key>
  <array>
    <string>/bin/bash</string>
    <string>$REPO/ios/scripts/renew.sh</string>
  </array>
  <key>StartInterval</key>
  <integer>900</integer>
  <key>RunAtLoad</key>
  <true/>
  <key>ProcessType</key>
  <string>Standard</string>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key>
    <string>/usr/bin:/bin:/usr/sbin:/sbin</string>
  </dict>
  <key>StandardOutPath</key>
  <string>$LOGS/renewal.log</string>
  <key>StandardErrorPath</key>
  <string>$LOGS/renewal.log</string>
</dict>
</plist>
EOF

launchctl bootout "$DOMAIN/$LABEL" 2>/dev/null || true
launchctl bootstrap "$DOMAIN" "$PLIST"
echo "Готово: подпись продлевается сама за 2 дня до истечения, когда iPhone подключён к Mac (кабелем или по Wi-Fi)."
echo "Сейчас подпись действует до $(cat "$SUPPORT/installed-expiry" 2>/dev/null || echo '?'). Журнал: $LOGS/renewal.log"
