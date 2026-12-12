# HealthTrack

A personal health analytics platform on **Supabase**. Apple Health, Apple Fitness, FatSecret,
smart scales and Strong come together in one dashboard with trends, correlations and
recommendations. Data arrives automatically through a dedicated iPhone app, with no third-party
apps in between.

**Highlights**

- One shared parsing core (Apple Health XML, Strong CSV, app data, deduplication, sleep-night
  assembly) runs unchanged in the browser, in a Node CLI and in Deno Edge Functions.
- A 0.5 GB Apple Health export is parsed in the browser in about 10 seconds (Web Worker); the raw
  file never leaves the device.
- Native iPhone app (SwiftUI + HealthKit background delivery) wrapping the web UI through a
  `WKWebView` bridge.
- Statistics done properly: personal baselines, lagged correlations, LOWESS trends, and N-of-1
  experiments with bootstrap confidence intervals and permutation tests.
- Postgres with row-level security everywhere, hashed API tokens, SQL migrations tested on PGlite.
- Optional AI weekly review (Claude) that only ever sees aggregated summaries.

## Features

- **Overview**: training readiness (HRV and resting heart rate against your personal baseline,
  sleep, yesterday's load), Apple Fitness rings, key metrics with change versus last week, top
  recommendations.
- **Activity**: steps with a moving average, active calories, minutes against WHO guidelines, a
  yearly calendar, a day-of-week profile, ring-closing rate, daylight exposure.
- **Sleep**: stages per night, schedule (bedtime and wake time), regularity, sleep debt, social
  jet lag, sleep score, breathing rate, wrist temperature, SpO₂.
- **Heart and recovery**: resting heart rate and HRV with a personal-norm band, VO₂ max against
  age norms, daily heart-rate range, walking metrics.
- **Body signals**: every morning resting heart rate, HRV, breathing rate, wrist temperature and
  SpO₂ are compared with your 2-month baseline. If several metrics at once look like the start of
  an illness, or recovery has been worse than usual for several nights in a row, the iPhone app
  sends a notification; the Heart page shows today's deviations and the episodes of the last six
  months.
- **Body**: weight trend without "water noise", rate in kg and % per week, a forecast date for
  reaching the goal, fat and lean mass, a weekly table.
- **Nutrition**: eaten versus burned, macros, protein per kg of body weight, meals, top foods, a
  day-by-day diary. Real energy expenditure is estimated from weight and intake, as MacroFactor
  does.
- **Workouts**: tonnage and training load (TRIMP) by week, a calendar, sets per muscle group
  against the 10–20 per week zone, records, plateaus. Per-exercise progress charts: a grid of the
  most frequent exercises with their 1RM trend, and on an exercise page — 1RM, working weight or
  volume for 3 months, 6 months, a year or all time, with a smoothed trend (LOWESS) and records
  marked.
- **Norms**: about 30 metrics against reference ranges for your age and sex (resting heart rate,
  VO₂ max, sleep and its stages, SpO₂, WHO steps and minutes, BMI and body fat, protein, fibre,
  sugar, hearing, gait). Each norm cites its source and lists concrete steps when a metric is off;
  HRV is compared with your own history.
- **Insights**: about 25 recommendation rules (sleep, recovery, activity, weight, nutrition,
  training), a correlation explorer with D+1 and D+2 lags, and an optional AI weekly review
  (Claude).
- **Experiments**: a rule for 1–4 weeks ("no coffee after 2 pm", "in bed by 11:30 pm", "no
  alcohol" or your own) is compared with an equal period before it: the difference, a 95%
  confidence interval (bootstrap), a permutation test and the effect size for sleep, HRV, heart
  rate and other metrics. Night metrics are shifted by a day, and days that broke the rule are
  excluded.
- **Journal**: mood, energy, stress and tags (alcohol, late dinner, stress…). Shows how each tag
  affects sleep, HRV and heart rate the next day.
- **Local mode**: try it without an account; data stays in the browser.

## Where the data comes from

```
FatSecret (nutrition) ──────┐
OKOK scales (weight, fat %) ┤
Apple Watch / iPhone ───────┼──► Apple Health ──► HealthTrack app (HealthKit, background) ──► Edge Function `ingest` ──► Postgres
Strong (workouts) ──────────┘                            ▲
Strong CSV (sets, weights) ──► "Share" → HealthTrack ────┘
export.zip (full history) ──► browser (Web Worker) ─────────────────────────────────────────────────────────────────────┘
```

FatSecret, the scales, Strong and the watch all write to Apple Health, so a single
"Apple Health → HealthTrack" bridge covers everything. The bridge is the iPhone app (`ios/`): the
HealthTrack web UI in a native shell plus background HealthKit sync, including workouts, foods
and rings. Sets and weights from Strong arrive as a CSV file through the Share menu. Only
nutrition is taken from FatSecret and only workouts from Strong. Installation:
[docs/ios.md](docs/ios.md); how sync works: [docs/automation.md](docs/automation.md).

## Quick start (local, no Supabase)

```bash
npm install
npm run dev
```

Open http://localhost:5173, choose "Local mode", then "Sources". Drop in `export.zip` from Apple
Health and the CSV from Strong. A 0.5 GB export is parsed in the browser in about 10 seconds.

## Deploying with Supabase

1. Create a project at [supabase.com](https://supabase.com).
2. Link the repository and apply the schema:
   ```bash
   npx supabase login
   npx supabase link --project-ref <project-ref>
   npx supabase db push
   ```
   If `db push` fails with `Connection terminated unexpectedly`, the direct connection to
   `db.<ref>.supabase.co` is being cut by your network (some ISPs do this). Push the migrations
   through the Supavisor pooler instead; the CLI saves its address in `supabase/.temp/pooler-url`:
   ```bash
   npx supabase db push --db-url "postgresql://postgres.<project-ref>:<db-password>@aws-1-<region>.pooler.supabase.com:5432/postgres"
   ```
3. Deploy the Edge Functions. `verify_jwt` settings come from `supabase/config.toml`, and
   `--use-api` builds the functions on the server without Docker:
   ```bash
   npx supabase functions deploy ingest ai-coach --use-api
   ```
4. For the AI weekly review, add an Anthropic key (optional):
   ```bash
   npx supabase secrets set ANTHROPIC_API_KEY=sk-ant-...
   ```
5. Copy `.env.example` to `.env`. Set `VITE_SUPABASE_URL` and `VITE_SUPABASE_PUBLISHABLE_KEY`
   (Project Settings → API; the legacy anon key works too).
6. Set the URLs for auth emails. `supabase/config.toml` has `site_url` and
   `additional_redirect_urls` for `http://localhost:5173`. Add your domain and run
   `npx supabase config push`; the rest of the file matches the cloud project's defaults. The
   same can be done by hand: Authentication → URL Configuration.
7. Build and publish the frontend. It is a static SPA, so Vercel (`vercel.json` is included),
   Netlify (`public/_redirects`) or any static host will do. For Vercel:
   ```bash
   npx vercel link
   npx vercel env add VITE_SUPABASE_URL production
   npx vercel env add VITE_SUPABASE_PUBLISHABLE_KEY production
   npx vercel deploy --prod
   ```
   For automatic deploys, connect the repository: Settings → Git in the Vercel project, or
   `npx vercel git connect` (the Vercel GitHub app needs access to the repository). After that
   every push to `main` goes to production and other branches get preview links.
   `.vercelignore` keeps exports, CSVs and `.env` files from being uploaded. Add the site URL to
   `site_url` and `additional_redirect_urls` in `supabase/config.toml`, then run
   `npx supabase config push`. On the free Hobby plan, Vercel accepts deploys only if the author
   of the latest commit is linked to your account (GitHub or email).
8. Sign up in the app and install the iPhone app ([docs/ios.md](docs/ios.md)): "Sources" →
   "Connect Health" → "Load full history". For your own project, change `HT_WEB_URL` and
   `HT_INGEST_URL` in the build settings.
9. Close sign-ups. This is a personal instance, so `config.toml` already has
   `[auth] enable_signup = false`. When deploying from scratch, keep it `true` until your account
   exists, then set it back to `false` and run `npx supabase config push`. The sign-in page hides
   the "Sign up" tab by itself.

## Importing from a computer (CLI)

```bash
export HEALTHTRACK_INGEST_URL=https://<project-ref>.supabase.co/functions/v1/ingest
export HEALTHTRACK_TOKEN=ht_...
npm run import:apple-health -- ~/Downloads/export.zip   # --dry-run, --out batch.json
npm run import:strong -- ~/Downloads/strong.csv
```

## How it is built

- **Frontend**: Vite, React 19, TypeScript, Tailwind CSS 4, Recharts, TanStack Query. The chart
  palette is checked for colour-blind distinguishability; there are light and dark themes, and
  every chart has a table view.
- **Backend**: Supabase. Postgres with RLS, RPCs for merging data, Edge Functions `ingest`
  (automation webhook) and `ai-coach` (Claude).
- **iPhone app** `ios/`: SwiftUI, a `WKWebView` with the web UI and a `window.HealthTrackNative`
  bridge, HealthKit (statistics, background delivery), receiving CSV from Strong.
- **Shared core** `supabase/functions/_shared/`: parsers for Apple Health XML, app data, Strong
  CSV and Health Auto Export, source rules, deduplication and sleep-night assembly. The same code
  runs in the browser, in the Node CLI and in Deno (Edge Functions).

Details (data model, iPhone and Watch deduplication, workout merging, security) are in
[docs/architecture.md](docs/architecture.md).

## Development

```bash
npm run dev               # frontend
npm test                  # parsers, analytics, SQL migrations on PGlite (in-process Postgres)
npm run typecheck
npm run check:functions   # deno check for Edge Functions
npm run build
```

The iPhone app is built in Xcode (`ios/HealthTrack.xcodeproj`) or from the terminal, see
[docs/ios.md](docs/ios.md).

```
src/
  app/            shell, session, data hooks
  components/     UI, charts, domain widgets
  lib/analytics/  statistics, weight, sleep, heart, nutrition, workouts, correlations, journal
  lib/insights/   recommendation engine and the AI summary
  lib/store/      storage: Supabase and local (IndexedDB)
  pages/          pages
supabase/
  migrations/     schema, RLS, RPCs
  functions/      ingest, ai-coach and the shared _shared core
scripts/          CLI import
ios/              iPhone app (SwiftUI, HealthKit, WebView)
tests/            vitest (+ synthetic fixtures)
```

## Privacy

- The raw `export.xml` never leaves the browser: only daily totals, sleep nights, workouts and
  food entries reach the database.
- Every table is protected by RLS. API tokens are stored only as SHA-256 hashes.
- The AI review sends only an aggregated summary (averages, trends, detected patterns) to the
  Anthropic API, and only when you press the button.
- Recommendations are informational and do not replace a doctor's advice.
