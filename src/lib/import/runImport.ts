// Orchestrates file imports from the browser: parse (worker for Apple Health) → persist → log.

import { parseStrongCsv } from '@shared/strong.ts';
import type { NormalizedBatch } from '@shared/types.ts';
import type { DataStore } from '../data/types.ts';
import type { WorkerOut } from './appleHealth.worker.ts';

export interface ImportProgress {
  phase: 'parse' | 'save';
  /** 0…1 */
  fraction: number;
  label: string;
}

export interface ImportResult {
  source: string;
  summary: string;
  details: Record<string, unknown>;
  warnings: string[];
}

export type FileKind = 'apple_health' | 'strong' | 'batch' | 'unknown';

export async function detectFileKind(file: File): Promise<FileKind> {
  const name = file.name.toLowerCase();
  if (name.endsWith('.zip') || name.endsWith('.xml')) return 'apple_health';
  if (name.endsWith('.json')) return 'batch';
  if (name.endsWith('.csv')) {
    const head = await file.slice(0, 600).text();
    return /exercise name|упражнение/i.test(head) ? 'strong' : 'unknown';
  }
  return 'unknown';
}

function parseAppleHealthInWorker(file: File, onProgress: (p: ImportProgress) => void): Promise<NormalizedBatch> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./appleHealth.worker.ts', import.meta.url), { type: 'module' });
    worker.onmessage = (e: MessageEvent<WorkerOut>) => {
      const m = e.data;
      if (m.type === 'progress') {
        onProgress({
          phase: 'parse',
          fraction: m.totalBytes ? m.bytesRead / m.totalBytes : 0,
          label: `Чтение экспорта: ${(m.xmlBytes / 1e6).toFixed(0)} МБ XML`,
        });
      } else if (m.type === 'done') {
        worker.terminate();
        resolve(m.batch);
      } else {
        worker.terminate();
        reject(new Error(m.message));
      }
    };
    worker.onerror = (e) => {
      worker.terminate();
      reject(new Error(e.message || 'Ошибка обработки файла'));
    };
    worker.postMessage({ file });
  });
}

async function persist(store: DataStore, batch: NormalizedBatch, onProgress: (p: ImportProgress) => void) {
  return store.persistBatch(batch, (p) => onProgress({ phase: 'save', fraction: p.total ? p.done / p.total : 1, label: `Сохранение: ${p.step}` }));
}

export async function importFile(file: File, store: DataStore, timeZone: string, onProgress: (p: ImportProgress) => void): Promise<ImportResult> {
  const kind = await detectFileKind(file);
  const started = new Date().toISOString();
  try {
    let result: ImportResult;
    if (kind === 'apple_health') {
      const batch = await parseAppleHealthInWorker(file, onProgress);
      const saved = await persist(store, batch, onProgress);
      result = {
        source: 'apple_health_export',
        summary: `${batch.meta.firstDate ?? '?'} — ${batch.meta.lastDate ?? '?'}: ${saved.daily.toLocaleString('ru-RU')} дневных значений, ${saved.sleep} ночей, ${saved.workouts} тренировок, ${saved.food} приёмов пищи`,
        details: { ...saved, from: batch.meta.firstDate, to: batch.meta.lastDate, records: batch.meta.records, sources: batch.meta.sources },
        warnings: batch.meta.warnings,
      };
    } else if (kind === 'strong') {
      onProgress({ phase: 'parse', fraction: 0.2, label: 'Разбор CSV' });
      const parsed = parseStrongCsv(await file.text());
      if (!parsed.workouts.length) throw new Error(parsed.warnings.join('; ') || 'В файле нет тренировок');
      const saved = await store.persistStrong(parsed.workouts, timeZone, (p) =>
        onProgress({ phase: 'save', fraction: p.total ? p.done / p.total : 1, label: 'Сохранение тренировок' }),
      );
      result = {
        source: 'strong_csv',
        summary: `${saved.workouts} тренировок, ${saved.sets.toLocaleString('ru-RU')} подходов (${parsed.workouts[0].local_start.slice(0, 10)} — ${parsed.workouts.at(-1)!.local_start.slice(0, 10)})`,
        details: { ...saved },
        warnings: parsed.warnings,
      };
    } else if (kind === 'batch') {
      const json = JSON.parse(await file.text());
      const batch: NormalizedBatch = json.format === 'healthtrack.batch.v1' ? json.batch : json;
      if (!Array.isArray(batch?.daily)) throw new Error('Это не файл HealthTrack (ожидается результат npm run import:apple-health -- --out)');
      batch.sleep ??= [];
      batch.workouts ??= [];
      batch.rings ??= [];
      batch.food ??= [];
      const saved = await persist(store, batch, onProgress);
      result = { source: 'batch_json', summary: `${saved.daily} дневных значений, ${saved.workouts} тренировок`, details: { ...saved }, warnings: [] };
    } else {
      throw new Error('Неизвестный файл. Поддерживаются export.zip / export.xml из Apple Health, CSV из Strong и JSON из CLI.');
    }
    await store.logImport({ source: result.source, method: 'upload', status: 'success', started_at: started, finished_at: new Date().toISOString(), stats: result.details, error: null }).catch(() => undefined);
    return result;
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    await store.logImport({ source: kind, method: 'upload', status: 'error', started_at: started, finished_at: new Date().toISOString(), stats: {}, error: message }).catch(() => undefined);
    throw e;
  }
}
