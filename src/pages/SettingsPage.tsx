import { Check, Download, Trash2 } from 'lucide-react';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { PageHeader } from '../app/AppLayout.tsx';
import { useHealthData, useInvalidateData } from '../app/hooks.ts';
import { useSession, useStore } from '../app/session.tsx';
import { Button, Card, CardTitle, Input, Label, Modal, Select, Spinner } from '../components/ui/primitives.tsx';
import type { Profile } from '../lib/data/types.ts';

export default function SettingsPage() {
  const q = useHealthData();
  return (
    <>
      <PageHeader title="Настройки" sub="Профиль, цели и управление данными" period={false} />
      {q.data ? <Settings profile={q.data.profile} /> : <Spinner />}
    </>
  );
}

function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <div>
      <Label hint={hint}>{label}</Label>
      {children}
    </div>
  );
}

const numOrNull = (s: string) => (s.trim() === '' ? null : Number(s.replace(',', '.')));

function Settings({ profile }: { profile: Profile }) {
  const store = useStore();
  const { mode, email, signOut } = useSession();
  const invalidate = useInvalidateData();
  const [p, setP] = useState(profile);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirm, setConfirm] = useState(false);
  const [deleting, setDeleting] = useState(false);
  useEffect(() => setP(profile), [profile]);

  const zones = useMemo(() => {
    try {
      return (Intl as unknown as { supportedValuesOf(k: string): string[] }).supportedValuesOf('timeZone');
    } catch {
      return [p.timezone];
    }
  }, [p.timezone]);

  const set = <K extends keyof Profile>(k: K, v: Profile[K]) => {
    setSaved(false);
    setP((x) => ({ ...x, [k]: v }));
  };

  async function save() {
    setSaving(true);
    setError(null);
    try {
      const { id: _id, ...rest } = p;
      await store.saveProfile(rest);
      await invalidate();
      setSaved(true);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setSaving(false);
    }
  }

  async function exportData() {
    const raw = await store.loadAll();
    const blob = new Blob([JSON.stringify(raw)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `healthtrack-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(a.href);
  }

  async function deleteAll() {
    setDeleting(true);
    try {
      await store.deleteAll();
      await invalidate();
      setConfirm(false);
    } finally {
      setDeleting(false);
    }
  }

  return (
    <div className="max-w-3xl space-y-5">
      <Card>
        <CardTitle sub="Возраст и пол нужны для норм VO₂ max и расчёта нагрузки; часовой пояс — для привязки тренировок Strong">Профиль</CardTitle>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <Field label="Имя">
            <Input value={p.display_name ?? ''} onChange={(e) => set('display_name', e.target.value || null)} />
          </Field>
          <Field label="Дата рождения">
            <Input type="date" value={p.birth_date ?? ''} onChange={(e) => set('birth_date', e.target.value || null)} />
          </Field>
          <Field label="Пол">
            <Select value={p.sex ?? ''} onChange={(e) => set('sex', (e.target.value || null) as Profile['sex'])}>
              <option value="">Не указан</option>
              <option value="male">Мужской</option>
              <option value="female">Женский</option>
            </Select>
          </Field>
          <Field label="Рост" hint="см">
            <Input inputMode="decimal" value={p.height_cm ?? ''} onChange={(e) => set('height_cm', numOrNull(e.target.value))} />
          </Field>
          <Field label="Часовой пояс">
            <Select value={p.timezone} onChange={(e) => set('timezone', e.target.value)}>
              {zones.map((z) => (
                <option key={z} value={z}>
                  {z}
                </option>
              ))}
            </Select>
          </Field>
        </div>
      </Card>

      <Card>
        <CardTitle sub="Цели используются в графиках, кольцах прогресса и рекомендациях">Цели</CardTitle>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <Field label="Шагов в день">
            <Input inputMode="numeric" value={p.goal_steps} onChange={(e) => set('goal_steps', Number(e.target.value) || 0)} />
          </Field>
          <Field label="Сон" hint="часов">
            <Input inputMode="decimal" value={p.goal_sleep_hours} onChange={(e) => set('goal_sleep_hours', numOrNull(e.target.value) ?? 8)} />
          </Field>
          <Field label="Целевой вес" hint="кг">
            <Input inputMode="decimal" value={p.goal_weight_kg ?? ''} onChange={(e) => set('goal_weight_kg', numOrNull(e.target.value))} />
          </Field>
          <Field label="Тренировок в неделю">
            <Input inputMode="numeric" value={p.goal_workouts_per_week} onChange={(e) => set('goal_workouts_per_week', Number(e.target.value) || 0)} />
          </Field>
          <Field label="Минут упражнений в день">
            <Input inputMode="numeric" value={p.goal_exercise_min} onChange={(e) => set('goal_exercise_min', Number(e.target.value) || 0)} />
          </Field>
          <Field label="Активных калорий в день" hint="ккал">
            <Input inputMode="numeric" value={p.goal_active_kcal ?? ''} onChange={(e) => set('goal_active_kcal', numOrNull(e.target.value))} />
          </Field>
          <Field label="Калорийность рациона" hint="ккал">
            <Input inputMode="numeric" value={p.goal_kcal ?? ''} onChange={(e) => set('goal_kcal', numOrNull(e.target.value))} />
          </Field>
          <Field label="Белок" hint="г в день">
            <Input inputMode="numeric" value={p.goal_protein_g ?? ''} onChange={(e) => set('goal_protein_g', numOrNull(e.target.value))} />
          </Field>
        </div>
        <div className="mt-5 flex items-center gap-3">
          <Button variant="primary" onClick={save} loading={saving}>
            Сохранить
          </Button>
          {saved && (
            <span className="inline-flex items-center gap-1 text-sm text-good-ink">
              <Check className="size-4" /> Сохранено
            </span>
          )}
          {error && <span className="text-sm text-critical-ink">{error}</span>}
        </div>
      </Card>

      <Card>
        <CardTitle sub={mode === 'local' ? 'Локальный режим: данные хранятся в этом браузере' : `Аккаунт: ${email}`}>Данные</CardTitle>
        <div className="flex flex-wrap gap-2">
          <Button onClick={exportData}>
            <Download className="size-4" /> Скачать все данные (JSON)
          </Button>
          <Button variant="danger" onClick={() => setConfirm(true)}>
            <Trash2 className="size-4" /> Удалить все данные
          </Button>
          <Button variant="ghost" onClick={signOut}>
            Выйти
          </Button>
        </div>
      </Card>

      <Modal open={confirm} onClose={() => setConfirm(false)} title="Удалить все данные?">
        <p className="text-sm text-ink-2">Будут удалены все показатели, сон, тренировки, питание, дневник и история импорта. Действие нельзя отменить — при необходимости сначала скачайте копию.</p>
        <div className="mt-5 flex justify-end gap-2">
          <Button onClick={() => setConfirm(false)}>Отмена</Button>
          <Button variant="danger" onClick={deleteAll} loading={deleting}>
            Удалить навсегда
          </Button>
        </div>
      </Modal>
    </div>
  );
}
