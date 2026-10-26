// Bridge to the HealthTrack iPhone app (ios/), which shows this web app in a WebView and syncs
// Apple Health in the background. The app injects `window.HealthTrackNative` before the page
// loads and reports its sync state with the `healthtrack-native` window event
// (ios/HealthTrack/Shell/WebView.swift).

import { useEffect, useRef, useState } from 'react';

export interface NativeStatus {
  connected: boolean;
  syncing: boolean;
  progress?: string;
  lastSyncAt?: string;
  lastMessage?: string;
  lastError?: string;
  historySyncedAt?: string;
  /** Recent sync events, newest last ("26.10 19:52:10 старт: вся история"). */
  log?: string[];
  /** Permission for morning alerts; missing in app versions without them. */
  notifications?: 'authorized' | 'denied' | 'notDetermined';
  version: string;
}

export type NativeMessage =
  | { type: 'getStatus' }
  | { type: 'connect'; token: string; ingestUrl: string }
  | { type: 'syncNow' }
  | { type: 'syncHistory' }
  | { type: 'disconnect' }
  | { type: 'enableNotifications' }
  | { type: 'testNotification' };

interface NativeBridge {
  platform: 'ios';
  version: string;
  post(message: NativeMessage): void;
}

declare global {
  interface Window {
    HealthTrackNative?: NativeBridge;
  }
}

// Dev helper: `?mockNative` (or `?mockNative=connected`) imitates the app, so the bridge UI can be
// checked in a browser.
const mockNative = import.meta.env.DEV && typeof window !== 'undefined' ? new URLSearchParams(window.location.search).get('mockNative') : null;
if (mockNative !== null) {
  let status: NativeStatus = {
    connected: mockNative === 'connected',
    syncing: false,
    version: 'dev',
    log: ['26.10 19:43:01 старт: последние 2 дн.', '26.10 19:43:09 готово: Синхронизировано: 2 дня, 2 ночи сна'],
    notifications: 'notDetermined',
  };
  const emit = (patch: Partial<NativeStatus> = {}) => {
    status = { ...status, ...patch };
    window.dispatchEvent(new CustomEvent('healthtrack-native', { detail: status }));
  };
  const finish = (lastMessage: string) => setTimeout(() => emit({ syncing: false, progress: undefined, lastSyncAt: new Date().toISOString(), lastMessage }), 1200);
  window.HealthTrackNative = {
    platform: 'ios',
    version: 'dev',
    post(message) {
      console.info('[native]', message.type);
      if (message.type === 'getStatus') emit();
      if (message.type === 'connect') {
        emit({ connected: true, syncing: true, progress: 'Синхронизация…' });
        finish('Синхронизировано: 30 дней, 30 ночей сна, 12 тренировок, 87 записей питания');
      }
      if (message.type === 'syncNow') {
        emit({ syncing: true, progress: 'Синхронизация…' });
        finish('Синхронизировано: 7 дней, 7 ночей сна');
      }
      if (message.type === 'syncHistory') {
        emit({ syncing: true, progress: 'История: 2024-10-26 — 2024-11-24' });
        finish('История загружена с 2024-10-26');
      }
      if (message.type === 'disconnect') emit({ connected: false, lastMessage: undefined, lastSyncAt: undefined });
      if (message.type === 'enableNotifications') emit({ notifications: 'authorized' });
    },
  };
}

/** Set when the page runs inside the iPhone app. */
export const nativeApp: NativeBridge | null = typeof window !== 'undefined' ? (window.HealthTrackNative ?? null) : null;

export function postNative(message: NativeMessage): void {
  nativeApp?.post(message);
}

/** Live sync status of the iPhone app; null in a regular browser. */
export function useNativeStatus(): NativeStatus | null {
  const [status, setStatus] = useState<NativeStatus | null>(null);
  useEffect(() => {
    if (!nativeApp) return;
    const onStatus = (e: Event) => setStatus((e as CustomEvent<NativeStatus>).detail);
    window.addEventListener('healthtrack-native', onStatus);
    nativeApp.post({ type: 'getStatus' });
    return () => window.removeEventListener('healthtrack-native', onStatus);
  }, []);
  return status;
}

/** Calls `onSynced` whenever the app finishes a sync, so pages show the new data. */
export function useNativeSyncEffect(onSynced: () => void): void {
  const status = useNativeStatus();
  const last = useRef<string | undefined>(undefined);
  useEffect(() => {
    const at = status?.lastSyncAt;
    if (!at) return;
    if (last.current !== undefined && last.current !== at) onSynced();
    last.current = at;
  }, [status?.lastSyncAt, onSynced]);
}
