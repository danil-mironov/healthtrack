#!/usr/bin/env node
// Parses an Apple Health export on your computer and uploads it through the `ingest` function.
//
//   HEALTHTRACK_INGEST_URL=https://<project>.supabase.co/functions/v1/ingest \
//   HEALTHTRACK_TOKEN=ht_… \
//   npm run import:apple-health -- ~/Downloads/export.zip
//
// Options:
//   --out batch.json   also write the normalised data to a JSON file (can be imported in the web app)
//   --dry-run          parse only, do not upload

import { createReadStream, statSync, writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { readAppleHealthExport } from '../supabase/functions/_shared/apple-health-reader.ts';
import type { NormalizedBatch } from '../supabase/functions/_shared/types.ts';

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    out: { type: 'string' },
    'dry-run': { type: 'boolean', default: false },
    'chunk-size': { type: 'string', default: '4000' },
  },
});

const file = positionals[0];
if (!file) {
  console.error('Usage: npm run import:apple-health -- <export.zip|export.xml> [--out batch.json] [--dry-run]');
  process.exit(1);
}

const size = statSync(file).size;
const started = performance.now();
const batch = await readAppleHealthExport(createReadStream(file), size, (p) => {
  process.stderr.write(`\rЧтение: ${((p.bytesRead / p.totalBytes) * 100).toFixed(1)}%  (XML ${(p.xmlBytes / 1e6).toFixed(0)} МБ)`);
});
process.stderr.write('\n');
console.log(`Готово за ${((performance.now() - started) / 1000).toFixed(1)} с: ${batch.meta.records.toLocaleString('ru-RU')} записей, ${batch.meta.firstDate} → ${batch.meta.lastDate}`);
console.log(
  `  дневных значений: ${batch.daily.length}, ночей сна: ${batch.sleep.length}, тренировок: ${batch.workouts.length}, ` +
    `колец: ${batch.rings.length}, приёмов пищи: ${batch.food.length}`,
);
console.log(`  источники: ${batch.meta.sources.join(', ')}`);
for (const w of batch.meta.warnings) console.warn(`  ⚠ ${w}`);

if (values.out) {
  writeFileSync(values.out, JSON.stringify({ format: 'healthtrack.batch.v1', source: 'apple_health_export', batch }));
  console.log(`Сохранено в ${values.out}`);
}

if (values['dry-run']) process.exit(0);

const url = process.env.HEALTHTRACK_INGEST_URL;
const token = process.env.HEALTHTRACK_TOKEN;
if (!url || !token) {
  console.error('Для загрузки задайте HEALTHTRACK_INGEST_URL и HEALTHTRACK_TOKEN (или используйте --dry-run / --out).');
  process.exit(1);
}

/** Splits the batch into requests of at most `size` rows so each call stays well within limits. */
function* split(b: NormalizedBatch, size: number): Generator<Partial<NormalizedBatch>> {
  const keys = ['daily', 'sleep', 'workouts', 'rings', 'food'] as const;
  for (const key of keys) {
    const rows = b[key] as unknown[];
    for (let i = 0; i < rows.length; i += size) yield { [key]: rows.slice(i, i + size) } as Partial<NormalizedBatch>;
  }
  if (b.profile) yield { profile: b.profile };
}

const parts = [...split(batch, Number(values['chunk-size']))];
for (const [i, part] of parts.entries()) {
  const res = await fetch(url, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ format: 'healthtrack.batch.v1', source: 'cli', batch: { ...part, meta: { ...batch.meta, warnings: [] } } }),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    console.error(`\nОшибка загрузки (часть ${i + 1}/${parts.length}): ${res.status} ${JSON.stringify(body)}`);
    process.exit(1);
  }
  process.stderr.write(`\rЗагрузка: ${i + 1}/${parts.length}`);
}
process.stderr.write('\n');
console.log('Загружено ✓');
