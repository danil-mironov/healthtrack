import { createClient, type SupabaseClient } from '@supabase/supabase-js';

const url = import.meta.env.VITE_SUPABASE_URL;
const key = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY ?? import.meta.env.VITE_SUPABASE_ANON_KEY;

export const supabaseConfigured = Boolean(url && key);

export const supabase: SupabaseClient | null = supabaseConfigured
  ? createClient(url!, key!, { auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true } })
  : null;

/** Public URL of the ingest Edge Function (for automation setup instructions). */
export const ingestUrl = url ? `${url.replace(/\/$/, '')}/functions/v1/ingest` : null;

/** Whether the Auth server accepts new sign-ups (personal instances usually close them). */
export async function signupsOpen(): Promise<boolean> {
  if (!url || !key) return false;
  try {
    const res = await fetch(`${url.replace(/\/$/, '')}/auth/v1/settings`, { headers: { apikey: key } });
    if (!res.ok) return true;
    const settings = (await res.json()) as { disable_signup?: boolean };
    return !settings.disable_signup;
  } catch {
    return true;
  }
}
