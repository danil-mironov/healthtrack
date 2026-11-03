#!/bin/bash
# Keeps the HealthTrack iPhone app signed. A free Apple ID signs apps for 7 days only, so when
# the profile is about to expire this rebuilds the committed `main` with a fresh profile and
# installs it on the iPhone, over the cable or Wi-Fi, whenever the phone is reachable.
# launchd runs it every 15 minutes (ios/scripts/install-renewal.sh); most runs end after
# reading one date.
#
#   renew.sh          renew when the signature expires within RENEW_HOURS (default 48)
#   renew.sh --force  renew now

set -uo pipefail

SUPPORT="$HOME/Library/Application Support/HealthTrack"
LOGS="$HOME/Library/Logs/HealthTrack"
CONF="$SUPPORT/renewal.conf"
STATE="$SUPPORT/installed-expiry"   # ISO date the installed app's profile expires
RETRY="$SUPPORT/retry-after"        # epoch seconds: back off after a failed build
REMINDED="$SUPPORT/last-reminder"   # epoch seconds of the last "connect the iPhone" notice
mkdir -p "$SUPPORT" "$LOGS"
# shellcheck source=/dev/null
[ -f "$CONF" ] && . "$CONF"
: "${REPO:?set REPO in $CONF}"
: "${UDID:?set UDID in $CONF}"
BUNDLE="${BUNDLE:-io.github.ayopeepee.healthtrack}"
RENEW_HOURS="${RENEW_HOURS:-48}"
SRC="$SUPPORT/src"
DERIVED="$SUPPORT/build"
APP="$DERIVED/Build/Products/Release-iphoneos/HealthTrack.app"
PROFILES=("$HOME/Library/Developer/Xcode/UserData/Provisioning Profiles" "$HOME/Library/MobileDevice/Provisioning Profiles")

log() { echo "$(date '+%F %T') $*"; }
notify() { osascript -e "display notification \"$1\" with title \"HealthTrack\"" >/dev/null 2>&1 || true; }
to_epoch() { date -j -u -f '%Y-%m-%dT%H:%M:%SZ' "$1" +%s 2>/dev/null || echo 0; }
local_time() { date -j -r "$1" '+%d.%m в %H:%M'; }
profile_field() { security cms -D -i "$1" 2>/dev/null | plutil -extract "$2" raw -o - - 2>/dev/null; }

force=false
[ "${1:-}" = "--force" ] && force=true
now=$(date +%s)
expiry=$(cat "$STATE" 2>/dev/null || true)
expires_at=$(to_epoch "${expiry:-}")
left=$((expires_at - now))

if ! $force; then
  [ "$left" -gt $((RENEW_HOURS * 3600)) ] && exit 0
  [ "$now" -lt "$(cat "$RETRY" 2>/dev/null || echo 0)" ] && exit 0
fi

# Connected over the cable or the network? (no tunnel is opened for this check)
reachable() {
  local json rc
  json=$(mktemp)
  xcrun devicectl list devices --json-output "$json" >/dev/null 2>&1
  /usr/bin/python3 - "$json" "$UDID" <<'PY'
import json, sys
devices = json.load(open(sys.argv[1])).get("result", {}).get("devices", [])
for d in devices:
    if d.get("hardwareProperties", {}).get("udid") == sys.argv[2]:
        sys.exit(0 if d.get("connectionProperties", {}).get("transportType") else 1)
sys.exit(1)
PY
  rc=$?
  rm -f "$json"
  return $rc
}

if ! reachable; then
  # Less than a day left and the phone is away: remind on the Mac at most every 6 hours
  if [ "$left" -lt 86400 ] && [ $((now - $(cat "$REMINDED" 2>/dev/null || echo 0))) -gt 21600 ]; then
    if [ "$left" -gt 0 ]; then
      notify "Подпись приложения истекает $(local_time "$expires_at") — подключите iPhone к Mac, оно переустановится само"
    else
      notify "Подпись приложения истекла — подключите iPhone к Mac, оно переустановится само"
    fi
    echo "$now" >"$REMINDED"
  fi
  $force && log "iPhone $UDID не подключён"
  exit 0
fi

log "продление: подпись до ${expiry:-неизвестно}, iPhone подключён"

build() {
  # What is committed on main, never half-finished edits in the working copy
  if [ ! -e "$SRC/.git" ]; then
    git -C "$REPO" worktree add --detach "$SRC" main >/dev/null 2>&1 || { log "не удалось создать $SRC"; return 1; }
  fi
  git -C "$SRC" checkout --detach --force main >/dev/null 2>&1 || { log "не удалось обновить $SRC до main"; return 1; }

  # Xcode reuses a cached profile while it is valid: move this app's profiles aside so it asks
  # Apple for a new 7-day one
  mkdir -p "$SUPPORT/old-profiles"
  find "$SUPPORT/old-profiles" -name '*.mobileprovision' -mtime +30 -delete
  for dir in "${PROFILES[@]}"; do
    for p in "$dir"/*.mobileprovision; do
      [ -f "$p" ] || continue
      case "$(profile_field "$p" Entitlements.application-identifier)" in
        *."$BUNDLE")
          moved="$moved $(profile_field "$p" UUID)"
          mv -f "$p" "$SUPPORT/old-profiles/"
          ;;
      esac
    done
  done

  xcodebuild -project "$SRC/ios/HealthTrack.xcodeproj" -scheme HealthTrack -configuration Release \
    -destination 'generic/platform=iOS' -derivedDataPath "$DERIVED" -allowProvisioningUpdates build >"$LOGS/last-build.log" 2>&1 || {
    log "сборка не удалась, подробности в $LOGS/last-build.log; следующая попытка через 2 часа"
    return 1
  }
}

# A fresh build that could not be installed last time (phone locked) is installed as it is
moved=""
built_at=$(to_epoch "$(profile_field "$APP/embedded.mobileprovision" ExpirationDate)")
if ! $force && [ "$built_at" -gt $((expires_at + 86400)) ] && [ "$built_at" -gt $((now + 5 * 86400)) ]; then
  log "свежая сборка уже есть, ставлю её"
elif ! build; then
  echo $((now + 7200)) >"$RETRY"
  notify "Не удалось пересобрать приложение — подробности в ~/Library/Logs/HealthTrack"
  exit 1
fi
new=$(profile_field "$APP/embedded.mobileprovision" ExpirationDate)
new_at=$(to_epoch "$new")
if [[ " $moved " == *" $(profile_field "$APP/embedded.mobileprovision" UUID) "* ]] && ! $force; then
  # Apple returned the same profile: it can only be renewed once it expires
  log "Apple выдал тот же профиль (до $new); следующая попытка после его истечения"
  echo "$expires_at" >"$RETRY"
  exit 0
fi

if ! xcrun devicectl device install app --device "$UDID" "$APP" >"$LOGS/last-install.log" 2>&1; then
  log "установка не удалась (iPhone заблокирован или отключился?), попробую через 15 минут"
  exit 1
fi
echo "$new" >"$STATE"
rm -f "$REMINDED" "$RETRY"
until=$(local_time "$new_at")
log "установлено, подпись до $new"

# Start it, so background sync carries on without opening the app (needs an unlocked phone).
# Right after an install iOS may still be checking the new profile: try a few times.
for _ in 1 2 3 4; do
  if out=$(xcrun devicectl device process launch --terminate-existing --device "$UDID" "$BUNDLE" 2>&1); then
    log "приложение запущено"
    notify "Приложение переустановлено, подпись до $until"
    exit 0
  fi
  sleep 15
done
log "не удалось запустить: $(echo "$out" | grep -v '^\s*$' | tail -n 2 | tr '\n' ' ')"
if echo "$out" | grep -q "explicitly trusted"; then
  notify "Приложение переустановлено. Чтобы оно открылось: Настройки → Основные → VPN и управление устройством → Доверять"
else
  notify "Приложение переустановлено (подпись до $until). Откройте HealthTrack на iPhone, чтобы синхронизация продолжилась"
fi
