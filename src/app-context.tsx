import { useAudioPlayer } from 'expo-audio';
import * as Haptics from 'expo-haptics';
import { useSQLiteContext } from 'expo-sqlite';
import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';

export const SCALES = [0.85, 1, 1.15, 1.3, 1.5];
export interface Settings {
  dark: boolean;
  textStep: number;
  buttonStep: number;
  sound: boolean;
  vibrate: boolean;
}
const DEFAULTS: Settings = { dark: true, textStep: 1, buttonStep: 1, sound: true, vibrate: true };

const darkColors = {
  bg: '#111418', card: '#1c2128', text: '#f2f4f7', muted: '#aab4c0', border: '#56616e',
  accent: '#ffc247', onAccent: '#1a1200', go: '#5bd68a', onGo: '#06210f',
  danger: '#ff9b8a', onDanger: '#2b0802', link: '#7cc4ff', picked: '#3a2f12', warn: '#ffb36b',
};
const lightColors: typeof darkColors = {
  bg: '#f6f4ef', card: '#ffffff', text: '#15181c', muted: '#515962', border: '#7b828a',
  accent: '#ffc247', onAccent: '#1a1200', go: '#17663a', onGo: '#ffffff',
  danger: '#a52a17', onDanger: '#ffffff', link: '#0b5c9e', picked: '#ffe4a8', warn: '#8a4600',
};

interface Value {
  settings: Settings;
  update(patch: Partial<Settings>): void;
  colors: typeof darkColors;
  font(size: number): number;
  size(height: number): number;
  feedback(): void;
}
const Ctx = createContext<Value | null>(null);
export const useApp = () => useContext(Ctx)!;

export function AppProvider({ children }: { children: React.ReactNode }) {
  const db = useSQLiteContext();
  const [settings, setSettings] = useState<Settings | null>(null);
  const beep = useAudioPlayer(require('../assets/beep.wav'));

  useEffect(() => {
    db.getFirstAsync<{ value: string }>("SELECT value FROM settings WHERE key = 'app'")
      .then((row) => setSettings({ ...DEFAULTS, ...(row ? JSON.parse(row.value) : {}) }))
      .catch(() => setSettings(DEFAULTS));
  }, [db]);

  const update = useCallback((patch: Partial<Settings>) => {
    setSettings((old) => {
      const next = { ...(old ?? DEFAULTS), ...patch };
      db.runAsync("INSERT OR REPLACE INTO settings (key,value) VALUES ('app', ?)", [JSON.stringify(next)]).catch(() => {});
      return next;
    });
  }, [db]);

  const feedback = useCallback(() => {
    if (settings?.sound) beep.seekTo(0).then(() => beep.play()).catch(() => {});
    if (settings?.vibrate) Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
  }, [settings, beep]);

  const value = useMemo<Value | null>(() => settings && ({
    settings, update, feedback,
    colors: settings.dark ? darkColors : lightColors,
    font: (n) => Math.round(n * SCALES[settings.textStep]),
    // Buttons never shrink below an easy-to-tap size, and grow with the text so labels fit.
    size: (n) => Math.max(48, Math.round(n * SCALES[settings.buttonStep])),
  }), [settings, update, feedback]);

  return value ? <Ctx.Provider value={value}>{children}</Ctx.Provider> : null;
}
