import { CloudUpload } from 'lucide-react';
import type { ReactNode } from 'react';
import { Link } from 'react-router';
import type { DateRange } from '../lib/analytics/period.ts';
import type { HealthData } from '../lib/data/dataset.ts';
import { Button, Card, EmptyState, Spinner } from '../components/ui/primitives.tsx';
import { useHealthData, useRange } from './hooks.ts';

export interface PageCtx {
  data: HealthData;
  range: DateRange;
  prev: DateRange;
}

/** Loads the dataset and renders children only when there is something to show. */
export function WithData({ children, allowEmpty }: { children: (ctx: PageCtx) => ReactNode; allowEmpty?: boolean }) {
  const q = useHealthData();
  const r = useRange(q.data);
  if (q.isLoading) return <Spinner label="Загружаем данные…" />;
  if (q.error) {
    return (
      <Card>
        <EmptyState title="Не удалось загрузить данные" text={String((q.error as Error).message ?? q.error)} action={<Button onClick={() => q.refetch()}>Повторить</Button>} />
      </Card>
    );
  }
  if (!q.data || !r) return null;
  if (q.data.isEmpty && !allowEmpty) return <NoDataYet />;
  return <div className={q.isFetching ? 'opacity-70 transition-opacity' : undefined}>{children({ data: q.data, ...r })}</div>;
}

export function NoDataYet() {
  return (
    <Card>
      <EmptyState
        icon={<CloudUpload className="size-10" />}
        title="Пока нет данных"
        text="Загрузите экспорт Apple Health (export.zip) и CSV из Strong или настройте автоматическую выгрузку — аналитика появится сразу после импорта."
        action={
          <Link to="/sources">
            <Button variant="primary">Подключить источники</Button>
          </Link>
        }
      />
    </Card>
  );
}

/** Small "no data in this period" placeholder for individual cards. */
export function NoPeriodData({ what = 'данных' }: { what?: string }) {
  return <p className="py-8 text-center text-sm text-muted">Нет {what} за выбранный период</p>;
}
