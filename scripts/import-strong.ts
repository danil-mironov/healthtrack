#!/usr/bin/env node
// Uploads a Strong CSV export through the `ingest` function (sets are replaced per workout,
// so uploading the full history every time is safe).
//
//   HEALTHTRACK_INGEST_URL=… HEALTHTRACK_TOKEN=ht_… npm run import:strong -- ~/Downloads/strong.csv

import { readFileSync } from 'node:fs';
import { parseStrongCsv } from '../supabase/functions/_shared/strong.ts';

const file = process.argv[2];
if (!file) {
  console.error('Usage: npm run import:strong -- <strong.csv>');
  process.exit(1);
}
const text = readFileSync(file, 'utf8');
const parsed = parseStrongCsv(text);
const sets = parsed.workouts.reduce((a, w) => a + w.sets.length, 0);
console.log(`Тренировок: ${parsed.workouts.length}, подходов: ${sets}`);
for (const w of parsed.warnings) console.warn(`  ⚠ ${w}`);

const url = process.env.HEALTHTRACK_INGEST_URL;
const token = process.env.HEALTHTRACK_TOKEN;
if (!url || !token) {
  console.error('Задайте HEALTHTRACK_INGEST_URL и HEALTHTRACK_TOKEN.');
  process.exit(1);
}
const res = await fetch(`${url}?format=strong`, {
  method: 'POST',
  headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'text/csv; charset=utf-8' },
  body: text,
});
const body = await res.json().catch(() => ({}));
if (!res.ok) {
  console.error(`Ошибка: ${res.status} ${JSON.stringify(body)}`);
  process.exit(1);
}
console.log('Загружено ✓', body);
