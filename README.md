# HealthTrack

Личная платформа аналитики здоровья на **Supabase**. Apple Health, Apple Fitness, FatSecret, умные весы и Strong собираются в одном дашборде с трендами, корреляциями и рекомендациями. Данные приходят автоматически через собственное приложение для iPhone, без сторонних приложений.

- **Обзор**: готовность к нагрузке (HRV и пульс покоя относительно личной нормы, сон, вчерашняя нагрузка), кольца Apple Fitness, ключевые показатели с динамикой к прошлой неделе, главные рекомендации.
- **Активность**: шаги со скользящим средним, активные калории, минуты по нормам ВОЗ, годовой календарь, профиль по дням недели, процент закрытых колец, дневной свет.
- **Сон**: стадии по ночам, режим (засыпание и подъём), регулярность, недосып, социальный джетлаг, оценка сна, дыхание, температура запястья, SpO₂.
- **Сердце и восстановление**: пульс покоя и HRV с коридором личной нормы, VO₂ max относительно возрастных норм, дневной диапазон пульса, показатели ходьбы.
- **Тело**: тренд веса без «шума воды», темп в кг и % в неделю, прогноз даты достижения цели, жировая и безжировая масса, недельная таблица.
- **Питание**: съедено против потраченного, БЖУ, белок на кг веса, приёмы пищи, топ продуктов, дневник по дням. Реальный расход оценивается по весу и питанию, как в MacroFactor.
- **Тренировки**: тоннаж и нагрузка (TRIMP) по неделям, календарь, подходы на мышечную группу против зоны 10–20 в неделю, рекорды, плато. Графики прогресса по упражнениям: сетка самых частых упражнений с трендом 1ПМ, а на странице упражнения — 1ПМ, рабочий вес или объём за 3 месяца, полгода, год или всё время, со сглаженным трендом (LOWESS) и отмеченными рекордами.
- **Нормы**: около 30 показателей против справочных диапазонов для вашего возраста и пола (пульс покоя, VO₂ max, сон и его стадии, SpO₂, шаги и минуты по ВОЗ, ИМТ и процент жира, белок, клетчатка, сахар, слух, походка). У каждой нормы есть источник и конкретные шаги, если показатель выбивается; HRV сравнивается с вашей собственной историей.
- **Инсайты**: около 25 правил-рекомендаций (сон, восстановление, активность, вес, питание, тренировки), обозреватель корреляций с лагом D+1 и D+2, ИИ-разбор недели (Claude, по желанию).
- **Дневник**: настроение, энергия, стресс и теги (алкоголь, поздний ужин, стресс…). Показывает, как каждый тег влияет на сон, HRV и пульс на следующий день.
- **Локальный режим**: попробовать без аккаунта, данные остаются в браузере.

## Откуда берутся данные

```
FatSecret (питание) ────────┐
Весы OKOK (вес, % жира) ────┤
Apple Watch / iPhone ───────┼──► Apple Health ──► приложение HealthTrack (HealthKit, в фоне) ──► Edge Function `ingest` ──► Postgres
Strong (тренировки) ────────┘                            ▲
Strong CSV (подходы, веса) ──► «Поделиться» → HealthTrack ┘
export.zip (полная история) ──► браузер (Web Worker) ──────────────────────────────────────────────────────────────────┘
```

FatSecret, весы, Strong и часы пишут данные в Apple Health, поэтому один мост «Apple Health → HealthTrack» покрывает всё. Мост — приложение для iPhone (`ios/`): это веб-интерфейс HealthTrack в нативной оболочке плюс синхронизация HealthKit в фоне — с тренировками, продуктами и кольцами. Подходы и веса из Strong приходят CSV-файлом через меню «Поделиться». Из FatSecret берётся только питание, из Strong — только тренировки. Установка — [docs/ios.md](docs/ios.md), устройство синхронизации — [docs/automation.md](docs/automation.md).

## Быстрый старт (локально, без Supabase)

```bash
npm install
npm run dev
```

Откройте http://localhost:5173, выберите «Локальный режим», затем «Источники». Перетащите `export.zip` из Apple Health и CSV из Strong. Экспорт на 0,5 ГБ разбирается в браузере примерно за 10 секунд.

## Развёртывание с Supabase

1. Создайте проект на [supabase.com](https://supabase.com).
2. Привяжите репозиторий и примените схему:
   ```bash
   npx supabase login
   npx supabase link --project-ref <project-ref>
   npx supabase db push
   ```
   Если `db push` падает с `Connection terminated unexpectedly`, значит прямое подключение к `db.<ref>.supabase.co` режется сетью (такое бывает у некоторых провайдеров). Тогда отправляйте миграции через пулер Supavisor. Его адрес CLI сохраняет в `supabase/.temp/pooler-url`:
   ```bash
   npx supabase db push --db-url "postgresql://postgres.<project-ref>:<db-password>@aws-1-<region>.pooler.supabase.com:5432/postgres"
   ```
3. Задеплойте Edge Functions. Настройки `verify_jwt` берутся из `supabase/config.toml`, а `--use-api` собирает функции на сервере без Docker:
   ```bash
   npx supabase functions deploy ingest ai-coach --use-api
   ```
4. Для ИИ-разбора недели добавьте ключ Anthropic (необязательно):
   ```bash
   npx supabase secrets set ANTHROPIC_API_KEY=sk-ant-...
   ```
5. Скопируйте `.env.example` в `.env`. Укажите `VITE_SUPABASE_URL` и `VITE_SUPABASE_PUBLISHABLE_KEY` (Project Settings → API; подойдёт и legacy anon key).
6. Пропишите адреса для писем авторизации. В `supabase/config.toml` указаны `site_url` и `additional_redirect_urls` для `http://localhost:5173`. Добавьте свой домен и выполните `npx supabase config push`; остальные настройки в файле совпадают с настройками облачного проекта по умолчанию. То же можно сделать вручную: Authentication → URL Configuration.
7. Соберите и опубликуйте фронтенд. Это статическое SPA, поэтому подойдёт Vercel (`vercel.json` уже есть), Netlify (`public/_redirects`) или любой хостинг статики. Для Vercel:
   ```bash
   npx vercel link
   npx vercel env add VITE_SUPABASE_URL production
   npx vercel env add VITE_SUPABASE_PUBLISHABLE_KEY production
   npx vercel deploy --prod
   ```
   Для автодеплоя подключите репозиторий: Settings → Git в проекте Vercel или `npx vercel git connect` (у приложения Vercel в GitHub должен быть доступ к репозиторию). После этого каждый push в `main` публикуется на продакшн, а остальные ветки получают превью-ссылки. `.vercelignore` не даёт загрузить на хостинг экспорты, CSV и `.env`-файлы. Адрес сайта добавьте в `site_url` и `additional_redirect_urls` в `supabase/config.toml`, затем выполните `npx supabase config push`. На бесплатном плане Hobby Vercel принимает деплои, только если автор последнего коммита привязан к вашему аккаунту (GitHub или email).
8. Зарегистрируйтесь в приложении и установите приложение для iPhone ([docs/ios.md](docs/ios.md)): «Источники» → «Подключить «Здоровье»» → «Загрузить всю историю». Для своего проекта поменяйте `HT_WEB_URL` и `HT_INGEST_URL` в настройках сборки.
9. Закройте регистрацию. Это личный инстанс, поэтому в `config.toml` уже стоит `[auth] enable_signup = false`. Если разворачиваете с нуля, оставьте `true` до создания своего аккаунта, потом верните `false` и выполните `npx supabase config push`. Страница входа сама спрячет вкладку «Регистрация».

## Импорт с компьютера (CLI)

```bash
export HEALTHTRACK_INGEST_URL=https://<project-ref>.supabase.co/functions/v1/ingest
export HEALTHTRACK_TOKEN=ht_...
npm run import:apple-health -- ~/Downloads/export.zip   # --dry-run, --out batch.json
npm run import:strong -- ~/Downloads/strong.csv
```

## Как это устроено

- **Фронтенд**: Vite, React 19, TypeScript, Tailwind CSS 4, Recharts, TanStack Query. Палитра графиков проверена на различимость при дальтонизме; есть светлая и тёмная тема, у каждого графика есть табличный вид.
- **Backend**: Supabase. Postgres с RLS, RPC для слияния данных, Edge Functions `ingest` (вебхук автоматизаций) и `ai-coach` (Claude).
- **Приложение для iPhone** `ios/`: SwiftUI, WKWebView с веб-интерфейсом и мостом `window.HealthTrackNative`, HealthKit (статистика, фоновая доставка), приём CSV из Strong.
- **Общее ядро** `supabase/functions/_shared/`: парсеры Apple Health XML, данных приложения, Strong CSV и Health Auto Export, правила источников, дедупликация и сборка ночей сна. Один и тот же код работает в браузере, в Node CLI и в Deno (Edge Functions).

Подробности (модель данных, дедупликация iPhone и Watch, слияние тренировок, безопасность) описаны в [docs/architecture.md](docs/architecture.md).

## Разработка

```bash
npm run dev               # фронтенд
npm test                  # парсеры, аналитика, SQL-миграции на PGlite (Postgres в процессе)
npm run typecheck
npm run check:functions   # deno check для Edge Functions
npm run build
```

Приложение для iPhone собирается в Xcode (`ios/HealthTrack.xcodeproj`) или из терминала, см. [docs/ios.md](docs/ios.md).

```
src/
  app/            каркас, сессия, хуки данных
  components/     UI, графики, доменные виджеты
  lib/analytics/  статистика, вес, сон, сердце, питание, тренировки, корреляции, дневник
  lib/insights/   движок рекомендаций и сводка для ИИ
  lib/store/      хранилища: Supabase и локальное (IndexedDB)
  pages/          страницы
supabase/
  migrations/     схема, RLS, RPC
  functions/      ingest, ai-coach и общее ядро _shared
scripts/          CLI-импорт
ios/              приложение для iPhone (SwiftUI, HealthKit, WebView)
tests/            vitest (+ синтетические фикстуры)
```

## Приватность

- Сырой `export.xml` не покидает браузер: в базу попадают только дневные итоги, ночи сна, тренировки и записи питания.
- Все таблицы защищены RLS. API-токены хранятся только как SHA-256-хеш.
- ИИ-разбор отправляет в Anthropic API только агрегированную сводку (средние, тренды, найденные закономерности) и только по нажатию кнопки.
- Рекомендации носят информационный характер и не заменяют консультацию врача.
