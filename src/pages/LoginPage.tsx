import { HardDrive, Mail } from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';
import { Navigate } from 'react-router';
import { useSession } from '../app/session.tsx';
import { Button, Card, Input, Label, Segmented } from '../components/ui/primitives.tsx';
import { signupsOpen, supabase, supabaseConfigured } from '../lib/supabase.ts';

type Tab = 'signin' | 'signup' | 'magic';

export default function LoginPage() {
  const { mode, ready, enterLocalMode } = useSession();
  const [tab, setTab] = useState<Tab>('signin');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ tone: 'ok' | 'error'; text: string } | null>(null);
  const [canSignUp, setCanSignUp] = useState(true);

  useEffect(() => {
    if (!supabaseConfigured) return;
    void signupsOpen().then((open) => {
      setCanSignUp(open);
      if (!open) setTab((t) => (t === 'signup' ? 'signin' : t));
    });
  }, []);

  if (ready && mode) return <Navigate to="/" replace />;

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!supabase) return;
    setBusy(true);
    setMessage(null);
    try {
      if (tab === 'signin') {
        const { error } = await supabase.auth.signInWithPassword({ email, password });
        if (error) throw error;
      } else if (tab === 'signup') {
        const { data, error } = await supabase.auth.signUp({ email, password, options: { emailRedirectTo: window.location.origin } });
        if (error) throw error;
        if (!data.session) setMessage({ tone: 'ok', text: 'Проверьте почту и подтвердите адрес, затем войдите.' });
      } else {
        const { error } = await supabase.auth.signInWithOtp({
          email,
          options: { emailRedirectTo: window.location.origin, shouldCreateUser: canSignUp },
        });
        if (error) throw error;
        setMessage({ tone: 'ok', text: 'Ссылка для входа отправлена на почту.' });
      }
    } catch (err) {
      setMessage({ tone: 'error', text: err instanceof Error ? err.message : String(err) });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex min-h-dvh items-center justify-center p-4">
      <div className="w-full max-w-md">
        <div className="mb-6 flex items-center justify-center gap-2">
          <img src="/favicon.svg" alt="" className="size-9" />
          <span className="text-2xl font-semibold tracking-tight">HealthTrack</span>
        </div>
        <p className="mb-6 text-center text-sm text-muted">
          Apple Health, Apple Fitness, FatSecret, умные весы и Strong — в одном месте, с трендами и рекомендациями.
        </p>
        <Card className="p-5 sm:p-6">
          {supabaseConfigured ? (
            <>
              <div className="mb-5 flex justify-center">
                <Segmented<Tab>
                  value={tab}
                  onChange={(t) => {
                    setTab(t);
                    setMessage(null);
                  }}
                  options={[
                    { value: 'signin' as Tab, label: 'Вход' },
                    ...(canSignUp ? [{ value: 'signup' as Tab, label: 'Регистрация' }] : []),
                    { value: 'magic' as Tab, label: 'По ссылке' },
                  ]}
                />
              </div>
              <form onSubmit={submit} className="space-y-4">
                <div>
                  <Label htmlFor="email">Email</Label>
                  <Input id="email" type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} />
                </div>
                {tab !== 'magic' && (
                  <div>
                    <Label htmlFor="password">Пароль</Label>
                    <Input
                      id="password"
                      type="password"
                      autoComplete={tab === 'signup' ? 'new-password' : 'current-password'}
                      required
                      minLength={8}
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                    />
                  </div>
                )}
                {message && (
                  <p className={message.tone === 'error' ? 'text-sm text-critical-ink' : 'text-sm text-good-ink'} role="status">
                    {message.text}
                  </p>
                )}
                {!canSignUp && <p className="text-xs text-muted">Регистрация новых пользователей закрыта — вход только для владельца.</p>}
                <Button type="submit" variant="primary" className="w-full" loading={busy}>
                  {tab === 'magic' && <Mail className="size-4" />}
                  {tab === 'signin' ? 'Войти' : tab === 'signup' ? 'Создать аккаунт' : 'Отправить ссылку'}
                </Button>
              </form>
            </>
          ) : (
            <div className="space-y-2 text-sm">
              <p className="font-medium text-ink">Supabase не настроен</p>
              <p className="text-muted">
                Укажите <code className="rounded bg-surface-2 px-1">VITE_SUPABASE_URL</code> и{' '}
                <code className="rounded bg-surface-2 px-1">VITE_SUPABASE_PUBLISHABLE_KEY</code> в файле <code className="rounded bg-surface-2 px-1">.env</code> (см. README),
                или попробуйте приложение в локальном режиме.
              </p>
            </div>
          )}
          <div className="my-5 flex items-center gap-3 text-xs text-muted">
            <span className="h-px flex-1 bg-line" />
            или
            <span className="h-px flex-1 bg-line" />
          </div>
          <Button className="w-full" onClick={enterLocalMode}>
            <HardDrive className="size-4" />
            Локальный режим — без аккаунта
          </Button>
          <p className="mt-2 text-center text-xs text-muted">Данные хранятся только в этом браузере. Автосинхронизация недоступна.</p>
        </Card>
      </div>
    </div>
  );
}
