# Приложение HealthTrack для iPhone

Нативная оболочка вокруг веб-версии (`ios/`, SwiftUI + WebKit + HealthKit):

- весь интерфейс — это сайт HealthTrack во встроенном браузере, поэтому новые фичи сайта сразу появляются и в приложении;
- нативные части: синхронизация «Здоровья» в фоне, разрешения HealthKit, приём CSV из Strong через меню «Поделиться», утренние уведомления о сигналах организма (сервер присылает `alert` в ответе на синхронизацию; включаются в «Источниках»).

Как устроена синхронизация, что и откуда берётся — в [automation.md](automation.md).

## Что нужно

- Mac с Xcode 26 или новее.
- iPhone с iOS 17 или новее и кабель (первая установка идёт по кабелю; дальше Xcode умеет ставить и по Wi-Fi).
- Apple ID. Бесплатного достаточно, но подпись приложения действует 7 дней: раз в неделю его нужно переустановить из Xcode (данные и вход сохраняются). С платным Apple Developer Program ($99 в год) подпись действует год и можно раздавать сборки через TestFlight.

## Установка

1. Откройте `ios/HealthTrack.xcodeproj` в Xcode.
2. Xcode → Settings → Accounts → «+» → Apple ID, войдите.
3. Слева выберите проект HealthTrack → цель HealthTrack → вкладка Signing & Capabilities → Team: ваш Apple ID (Personal Team). Если Xcode пишет, что идентификатор `io.github.ayopeepee.healthtrack` занят, поменяйте Bundle Identifier на любой свой, например `com.<имя>.healthtrack`.
4. На iPhone включите режим разработчика: «Настройки» → «Конфиденциальность и безопасность» → «Режим разработчика» (телефон перезагрузится). Подключите iPhone к Mac кабелем и нажмите «Доверять».
5. В Xcode выберите iPhone в списке устройств вверху и нажмите Run (⌘R).
6. С бесплатным Apple ID при первом запуске iOS скажет, что разработчик не подтверждён: «Настройки» → «Основные» → «VPN и управление устройством» → ваш Apple ID → «Доверять».
7. В приложении войдите тем же email и паролем, что и на сайте, откройте «Ещё» → «Источники» → «Подключить «Здоровье»» и выберите «Включить все». Сразу загрузятся последние 30 дней.

Если в HealthTrack ещё нет полного экспорта «Здоровья», нажмите там же «Загрузить всю историю»: приложение отправит её помесячно.

## Проверка в симуляторе

Отладочная сборка понимает аргументы запуска (`ios/HealthTrack/Support/DebugTools.swift`):

| Аргумент | Что делает |
|---|---|
| `-HTWebURL http://localhost:5173` | открывает локальный `npm run dev` вместо продакшена |
| `-HTDebugToken ht_… -HTDebugIngest URL` | подключает синхронизацию без веб-интерфейса |
| `-HTDebugSeed YES` | записывает в «Здоровье» симулятора несколько дней тестовых данных |
| `-HTDebugSync YES` | при запуске запрашивает доступ и синхронизирует |

```bash
cd ios
xcodebuild -project HealthTrack.xcodeproj -scheme HealthTrack -destination 'platform=iOS Simulator,name=iPhone 17 Pro' -derivedDataPath build build
xcrun simctl install booted build/Build/Products/Debug-iphonesimulator/HealthTrack.app
xcrun simctl launch booted io.github.ayopeepee.healthtrack -HTDebugToken ht_test -HTDebugIngest http://localhost:8787/ingest -HTDebugSeed YES -HTDebugSync YES
```

Чтобы ничего не записать в рабочую базу, направляйте `-HTDebugIngest` на локальную заглушку, которая разбирает запрос тем же `normalizeAppPayload` и печатает результат.

## Свой сервер

Адреса сайта и функции `ingest` заданы в настройках сборки `HT_WEB_URL` и `HT_INGEST_URL` (Build Settings цели HealthTrack). При подключении сайт сам передаёт приложению адрес `ingest` и токен, поэтому `HT_INGEST_URL` нужен только как запасной вариант.
