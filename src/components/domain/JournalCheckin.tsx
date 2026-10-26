import { Check } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useInvalidateData } from '../../app/hooks.ts';
import { useStore } from '../../app/session.tsx';
import { TAGS } from '../../lib/analytics/journal.ts';
import type { HealthData } from '../../lib/data/dataset.ts';
import type { JournalEntry } from '../../lib/data/types.ts';
import { fmtDate } from '../../lib/format.ts';
import { cn } from '../../lib/utils.ts';
import { Button, Card, CardTitle } from '../ui/primitives.tsx';

const SCALES: { key: 'mood' | 'energy' | 'stress'; label: string; low: string; high: string }[] = [
  { key: 'mood', label: 'Настроение', low: 'плохое', high: 'отличное' },
  { key: 'energy', label: 'Энергия', low: 'без сил', high: 'бодрость' },
  { key: 'stress', label: 'Стресс', low: 'спокойно', high: 'очень высокий' },
];

export function JournalCheckin({ data, date = data.today }: { data: HealthData; date?: string }) {
  const store = useStore();
  const invalidate = useInvalidateData();
  const existing = data.journal.get(date);
  const [entry, setEntry] = useState<JournalEntry>(existing ?? { date, mood: null, energy: null, stress: null, tags: [], note: null });
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    setEntry(existing ?? { date, mood: null, energy: null, stress: null, tags: [], note: null });
    setSaved(false);
  }, [existing, date]);

  const toggleTag = (t: string) =>
    setEntry((e) => ({ ...e, tags: e.tags.includes(t) ? e.tags.filter((x) => x !== t) : [...e.tags, t] }));

  async function save() {
    setSaving(true);
    try {
      await store.saveJournal(entry);
      setSaved(true);
      await invalidate();
    } finally {
      setSaving(false);
    }
  }

  return (
    <Card>
      <CardTitle sub={`Отметки помогают найти, что влияет на ваш сон и восстановление · ${fmtDate(date, 'weekday')}`}>Как прошёл день?</CardTitle>
      <div className="space-y-4">
        {SCALES.map((s) => (
          <div key={s.key}>
            <div className="mb-1.5 flex items-center justify-between text-[13px]">
              <span className="font-medium text-ink-2">{s.label}</span>
              <span className="text-xs text-muted">
                1 — {s.low}, 5 — {s.high}
              </span>
            </div>
            <div className="grid grid-cols-5 gap-1.5" role="radiogroup" aria-label={s.label}>
              {[1, 2, 3, 4, 5].map((n) => (
                <button
                  key={n}
                  role="radio"
                  aria-checked={entry[s.key] === n}
                  onClick={() => setEntry((e) => ({ ...e, [s.key]: e[s.key] === n ? null : n }))}
                  className={cn(
                    'h-9 rounded-xl border text-sm font-medium transition-colors',
                    entry[s.key] === n ? 'border-accent bg-accent text-white' : 'border-line bg-surface text-ink-2 hover:bg-surface-2',
                  )}
                >
                  {n}
                </button>
              ))}
            </div>
          </div>
        ))}
        <div>
          <div className="mb-1.5 text-[13px] font-medium text-ink-2">Что было сегодня</div>
          <div className="flex flex-wrap gap-1.5">
            {TAGS.map((t) => (
              <button
                key={t.key}
                onClick={() => toggleTag(t.key)}
                aria-pressed={entry.tags.includes(t.key)}
                className={cn(
                  'rounded-full border px-3 py-1 text-xs transition-colors',
                  entry.tags.includes(t.key) ? 'border-accent bg-accent-soft text-accent-ink' : 'border-line text-ink-2 hover:bg-surface-2',
                )}
              >
                {t.label}
              </button>
            ))}
          </div>
        </div>
        <textarea
          value={entry.note ?? ''}
          onChange={(e) => setEntry((x) => ({ ...x, note: e.target.value || null }))}
          placeholder="Заметка (необязательно)"
          rows={2}
          maxLength={2000}
          className="w-full rounded-xl border border-line bg-surface px-3 py-2 text-sm text-ink placeholder:text-muted focus:border-accent focus:outline-none"
        />
        <div className="flex items-center gap-3">
          <Button variant="primary" onClick={save} loading={saving}>
            Сохранить
          </Button>
          {saved && (
            <span className="inline-flex items-center gap-1 text-sm text-good-ink">
              <Check className="size-4" /> Сохранено
            </span>
          )}
        </div>
      </div>
    </Card>
  );
}
