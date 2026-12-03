import React, { createContext, useCallback, useContext, useRef, useState } from 'react';
import { Modal, View } from 'react-native';
import { useApp, useDb } from './app-context';
import { checkPin, checkRecovery, clearPin, loadPin } from './pin';
import { Btn, Field, T } from './ui';

const Ctx = createContext<{ requirePin(): Promise<boolean> } | null>(null);
/** Asks for the PIN when one is set. Resolves true if there is no PIN or it was entered correctly. */
export const usePin = () => useContext(Ctx)!;

const UNLOCK_MS = 5 * 60 * 1000;

export function PinProvider({ children }: { children: React.ReactNode }) {
  const db = useDb();
  const { colors } = useApp();
  const unlockedUntil = useRef(0);
  const [ask, setAsk] = useState<{ done(ok: boolean): void } | null>(null);
  const [text, setText] = useState('');
  const [error, setError] = useState('');
  const [forgot, setForgot] = useState(false);

  const requirePin = useCallback(async () => {
    if (!(await loadPin(db))) return true;
    if (Date.now() < unlockedUntil.current) return true;
    setText(''); setError(''); setForgot(false);
    return new Promise<boolean>((done) => setAsk({ done }));
  }, [db]);

  const close = (ok: boolean) => { const a = ask; setAsk(null); a?.done(ok); };

  const submit = async () => {
    const rec = await loadPin(db);
    if (!rec) return close(true);
    if (forgot) {
      if (!checkRecovery(rec, text)) return setError('That recovery code is not right.');
      await clearPin(db);
      return close(true);
    }
    if (!checkPin(rec, text)) { setText(''); return setError('Wrong PIN. Try again.'); }
    unlockedUntil.current = Date.now() + UNLOCK_MS;
    close(true);
  };

  return (
    <Ctx.Provider value={{ requirePin }}>
      {children}
      {ask ? (
        <Modal visible transparent animationType="fade" onRequestClose={() => close(false)}>
          <View style={{ flex: 1, backgroundColor: '#000a', justifyContent: 'center', padding: 24 }}>
            <View style={{ backgroundColor: colors.bg, borderRadius: 18, padding: 20, gap: 14 }}>
              <T size={24} bold>{forgot ? 'Recovery code' : 'Enter PIN'}</T>
              {forgot ? <T>Type the 8-number recovery code you wrote down. The PIN will be removed, and you can set a new one in Settings.</T> : null}
              <Field label={forgot ? 'Recovery code' : 'PIN'} value={text} onChangeText={(t) => { setText(t.replace(/\D/g, '')); setError(''); }}
                keyboardType="number-pad" secureTextEntry={!forgot} maxLength={forgot ? 8 : 6} autoFocus />
              {error ? <T color={colors.danger} bold>{error}</T> : null}
              <Btn kind="accent" label="OK" disabled={!text} onPress={submit} />
              <Btn label="Cancel" onPress={() => close(false)} />
              <Btn label={forgot ? 'Back to PIN' : 'Forgot PIN?'} onPress={() => { setForgot(!forgot); setText(''); setError(''); }} />
            </View>
          </View>
        </Modal>
      ) : null}
    </Ctx.Provider>
  );
}
