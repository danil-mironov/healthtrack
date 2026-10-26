import {
  Dumbbell,
  FlaskConical,
  Footprints,
  Gauge,
  HardDrive,
  HeartPulse,
  LayoutDashboard,
  LogOut,
  Menu,
  Monitor,
  Moon,
  NotebookPen,
  Plug,
  Scale,
  Settings,
  Sparkles,
  Sun,
  Utensils,
  X,
} from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { NavLink, Outlet, useLocation } from 'react-router';
import { PERIODS, type PeriodKey } from '../lib/analytics/period.ts';
import { useNativeSyncEffect } from '../lib/native.ts';
import { cn } from '../lib/utils.ts';
import { Segmented } from '../components/ui/primitives.tsx';
import { useInvalidateData, usePeriod, useTheme, type ThemePref } from './hooks.ts';
import { useSession } from './session.tsx';

export const NAV = [
  { to: '/', label: 'Обзор', icon: LayoutDashboard },
  { to: '/activity', label: 'Активность', icon: Footprints },
  { to: '/sleep', label: 'Сон', icon: Moon },
  { to: '/heart', label: 'Сердце', icon: HeartPulse },
  { to: '/body', label: 'Тело', icon: Scale },
  { to: '/nutrition', label: 'Питание', icon: Utensils },
  { to: '/training', label: 'Тренировки', icon: Dumbbell },
  { to: '/norms', label: 'Нормы', icon: Gauge },
  { to: '/experiments', label: 'Эксперименты', icon: FlaskConical },
  { to: '/insights', label: 'Инсайты', icon: Sparkles },
  { to: '/journal', label: 'Дневник', icon: NotebookPen },
  { to: '/sources', label: 'Источники', icon: Plug },
  { to: '/settings', label: 'Настройки', icon: Settings },
] as const;

const MOBILE_TABS = ['/', '/activity', '/sleep', '/training'];

function NavItems({ onNavigate }: { onNavigate?: () => void }) {
  return (
    <nav className="flex flex-col gap-0.5">
      {NAV.map(({ to, label, icon: Icon }) => (
        <NavLink
          key={to}
          to={to}
          end={to === '/'}
          onClick={onNavigate}
          className={({ isActive }) =>
            cn(
              'flex items-center gap-3 rounded-xl px-3 py-2 text-sm transition-colors',
              isActive ? 'bg-surface-2 font-medium text-ink' : 'text-ink-2 hover:bg-surface-2 hover:text-ink',
            )
          }
        >
          <Icon className="size-[18px]" aria-hidden />
          {label}
        </NavLink>
      ))}
    </nav>
  );
}

function ThemeSwitch() {
  const [pref, setPref] = useTheme();
  return (
    <Segmented<ThemePref>
      size="sm"
      ariaLabel="Тема"
      value={pref}
      onChange={setPref}
      options={[
        { value: 'light', label: <Sun className="size-3.5" aria-label="Светлая" /> },
        { value: 'system', label: <Monitor className="size-3.5" aria-label="Как в системе" /> },
        { value: 'dark', label: <Moon className="size-3.5" aria-label="Тёмная" /> },
      ]}
    />
  );
}

function AccountBox() {
  const { mode, email, signOut } = useSession();
  return (
    <div className="space-y-3 border-t border-line pt-4">
      <div className="flex items-center gap-2 text-xs text-muted">
        {mode === 'local' ? <HardDrive className="size-3.5" /> : <span className="inline-block size-2 rounded-full bg-good" />}
        <span className="truncate">{mode === 'local' ? 'Локальный режим' : email}</span>
      </div>
      <div className="flex items-center justify-between gap-2">
        <ThemeSwitch />
        <button onClick={signOut} className="rounded-lg p-2 text-muted hover:bg-surface-2 hover:text-ink" title="Выйти" aria-label="Выйти">
          <LogOut className="size-4" />
        </button>
      </div>
    </div>
  );
}

export function PeriodPicker() {
  const [period, setPeriod] = usePeriod();
  return (
    <Segmented<PeriodKey>
      ariaLabel="Период"
      size="sm"
      value={period}
      onChange={setPeriod}
      options={PERIODS.map((p) => ({ value: p.key, label: <span title={p.label}>{p.short}</span> }))}
    />
  );
}

/** Page title row with the global period filter on the right. */
export function PageHeader({ title, sub, period = true, right }: { title: string; sub?: ReactNode; period?: boolean; right?: ReactNode }) {
  return (
    <header className="mb-5 flex flex-wrap items-end justify-between gap-3">
      <div className="min-w-0">
        <h1 className="text-2xl font-semibold tracking-tight text-ink">{title}</h1>
        {sub && <p className="mt-1 text-sm text-muted">{sub}</p>}
      </div>
      <div className="flex items-center gap-2">
        {right}
        {period && <PeriodPicker />}
      </div>
    </header>
  );
}

export function AppLayout() {
  const [open, setOpen] = useState(false);
  const { pathname } = useLocation();
  // Inside the iPhone app: show freshly synced Health data without a reload.
  useNativeSyncEffect(useInvalidateData());
  return (
    <div className="min-h-dvh lg:grid lg:grid-cols-[248px_1fr]">
      <aside className="sticky top-0 hidden h-dvh flex-col justify-between border-r border-line bg-surface px-3 py-5 lg:flex">
        <div>
          <Brand />
          <div className="mt-6">
            <NavItems />
          </div>
        </div>
        <AccountBox />
      </aside>

      {/* Mobile top bar */}
      <div className="sticky top-0 z-30 flex items-center justify-between border-b border-line bg-surface/90 px-4 py-3 backdrop-blur lg:hidden">
        <Brand />
        <button onClick={() => setOpen(true)} className="rounded-lg p-2 text-ink-2 hover:bg-surface-2" aria-label="Меню">
          <Menu className="size-5" />
        </button>
      </div>
      {open && (
        <div className="fixed inset-0 z-40 bg-black/40 lg:hidden" onClick={() => setOpen(false)}>
          <div className="absolute inset-y-0 right-0 flex w-72 flex-col justify-between bg-surface p-4" onClick={(e) => e.stopPropagation()}>
            <div>
              <div className="mb-4 flex items-center justify-between">
                <Brand />
                <button onClick={() => setOpen(false)} className="rounded-lg p-2 text-muted hover:bg-surface-2" aria-label="Закрыть меню">
                  <X className="size-5" />
                </button>
              </div>
              <NavItems onNavigate={() => setOpen(false)} />
            </div>
            <AccountBox />
          </div>
        </div>
      )}

      <main className="mx-auto w-full max-w-[1280px] px-4 pb-28 pt-5 sm:px-6 lg:px-8 lg:pb-12 lg:pt-8">
        <Outlet />
      </main>

      {/* Mobile tab bar */}
      <nav className="fixed inset-x-0 bottom-0 z-30 grid grid-cols-5 border-t border-line bg-surface/95 pb-[env(safe-area-inset-bottom)] backdrop-blur lg:hidden">
        {NAV.filter((n) => MOBILE_TABS.includes(n.to)).map(({ to, label, icon: Icon }) => (
          <NavLink key={to} to={to} end={to === '/'} className={({ isActive }) => cn('flex flex-col items-center gap-0.5 py-2 text-[11px]', isActive ? 'text-accent' : 'text-muted')}>
            <Icon className="size-5" aria-hidden />
            {label}
          </NavLink>
        ))}
        <button onClick={() => setOpen(true)} className={cn('flex flex-col items-center gap-0.5 py-2 text-[11px]', MOBILE_TABS.includes(pathname) ? 'text-muted' : 'text-accent')}>
          <Menu className="size-5" aria-hidden />
          Ещё
        </button>
      </nav>
    </div>
  );
}

function Brand() {
  return (
    <NavLink to="/" className="flex items-center gap-2 px-2">
      <img src="/favicon.svg" alt="" className="size-7" />
      <span className="text-[17px] font-semibold tracking-tight">HealthTrack</span>
    </NavLink>
  );
}
