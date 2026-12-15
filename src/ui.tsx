import React, { createContext, useCallback, useContext, useState } from 'react';
import { Image, KeyboardAvoidingView, Modal, Pressable, ScrollView, Text, TextInput, TextInputProps, TextProps, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useApp } from './app-context';
import type { Period } from './format';
import { photoUri } from './photos';

export function T({ size = 18, bold, color, style, ...rest }: TextProps & { size?: number; bold?: boolean; color?: string }) {
  const { colors, font } = useApp();
  return (
    <Text maxFontSizeMultiplier={1.3} {...rest}
      style={[{ fontSize: font(size), color: color ?? colors.text, fontWeight: bold ? '700' : '400' }, style]} />
  );
}

type Kind = 'accent' | 'go' | 'danger' | 'plain' | 'picked';
export function Btn({ label, onPress, kind = 'plain', height = 56, flex, disabled }: {
  label: string; onPress(): void; kind?: Kind; height?: number; flex?: boolean; disabled?: boolean;
}) {
  const { colors, size } = useApp();
  const look = {
    accent: [colors.accent, colors.onAccent, colors.accent],
    go: [colors.go, colors.onGo, colors.go],
    danger: [colors.danger, colors.onDanger, colors.danger],
    plain: [colors.card, colors.text, colors.border],
    picked: [colors.picked, colors.text, colors.accent],
  }[kind];
  return (
    <Pressable accessibilityRole="button" accessibilityState={{ disabled, selected: kind === 'picked' }}
      disabled={disabled} onPress={onPress}
      style={({ pressed }) => ({
        flex: flex ? 1 : undefined, minHeight: size(height), borderRadius: 14, borderWidth: kind === 'picked' ? 3 : 2,
        borderColor: look[2], backgroundColor: look[0], alignItems: 'center', justifyContent: 'center',
        paddingHorizontal: 12, paddingVertical: 6, opacity: disabled ? 0.4 : pressed ? 0.7 : 1,
      })}>
      <T bold size={20} color={look[1]} style={{ textAlign: 'center' }}>{label}</T>
    </Pressable>
  );
}

export const Row = ({ children }: { children: React.ReactNode }) => (
  <View style={{ flexDirection: 'row', gap: 10, alignItems: 'stretch' }}>{children}</View>
);

export function Field({ label, ...props }: TextInputProps & { label: string }) {
  const { colors, font, size } = useApp();
  return (
    <View style={{ gap: 4 }}>
      <T>{label}</T>
      <TextInput accessibilityLabel={label} maxFontSizeMultiplier={1.3} placeholderTextColor={colors.muted}
        selectTextOnFocus {...props}
        style={{ minHeight: size(54), borderWidth: 2, borderColor: colors.border, borderRadius: 12,
          backgroundColor: colors.card, color: colors.text, fontSize: font(20), paddingHorizontal: 14 }} />
    </View>
  );
}

export function Photo({ name, size }: { name: string | null; size: number }) {
  const { colors } = useApp();
  const box = { width: size, height: size, borderRadius: 10, backgroundColor: colors.border + '55' };
  if (name) return <Image source={{ uri: photoUri(name) }} style={box} />;
  return <View style={[box, { alignItems: 'center', justifyContent: 'center' }]}><T size={12} color={colors.muted}>No photo</T></View>;
}

/** A full-screen page that covers the tabs. */
export function Page({ title, onClose, children, footer }: {
  title: string; onClose(): void; children: React.ReactNode; footer?: React.ReactNode;
}) {
  const { colors } = useApp();
  return (
    <Modal visible animationType="slide" onRequestClose={onClose}>
      <SafeAreaView style={{ flex: 1, backgroundColor: colors.bg }}>
        <KeyboardAvoidingView behavior="padding" style={{ flex: 1 }}>
          <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ padding: 16, gap: 14 }}>
            <Btn label="Back" onPress={onClose} />
            <T size={28} bold>{title}</T>
            {children}
          </ScrollView>
          {footer ? <View style={{ padding: 16, gap: 10 }}>{footer}</View> : null}
        </KeyboardAvoidingView>
      </SafeAreaView>
    </Modal>
  );
}

type Ask = (title: string, message: string, ok?: string, safe?: string) => Promise<boolean>;
const DialogCtx = createContext<{ confirm: Ask; notify(title: string, message: string): Promise<void> } | null>(null);
export const useDialog = () => useContext(DialogCtx)!;

interface Open { title: string; message: string; ok?: string; safe?: string; done(answer: boolean): void }
function Dialog({ open, close }: { open: Open; close(answer: boolean): void }) {
  const { colors } = useApp();
  return (
    <Modal visible transparent animationType="fade" onRequestClose={() => close(false)}>
      <View style={{ flex: 1, backgroundColor: '#000a', justifyContent: 'center', padding: 24 }}>
        <ScrollView style={{ flexGrow: 0, backgroundColor: colors.bg, borderRadius: 18 }} contentContainerStyle={{ padding: 20, gap: 14 }}>
          <T size={24} bold>{open.title}</T>
          <T>{open.message}</T>
          {open.ok && open.safe ? (<><Btn kind="accent" height={68} label={open.safe} onPress={() => close(false)} /><Btn kind="danger" height={48} label={open.ok} onPress={() => close(true)} /></>)
            : open.ok ? (<><Btn kind="danger" label={open.ok} onPress={() => close(true)} /><Btn label="Cancel" onPress={() => close(false)} /></>)
            : <Btn kind="accent" label="OK" onPress={() => close(true)} />}
        </ScrollView>
      </View>
    </Modal>
  );
}

export function DialogProvider({ children }: { children: React.ReactNode }) {
  const [open, setOpen] = useState<Open | null>(null);
  const confirm = useCallback<Ask>((title, message, ok = 'Yes', safe) =>
    new Promise((done) => setOpen({ title, message, ok, safe, done })), []);
  const notify = useCallback((title: string, message: string) =>
    new Promise<void>((res) => setOpen({ title, message, done: () => res() })), []);
  return (
    <DialogCtx.Provider value={{ confirm, notify }}>
      {children}
      {open ? <Dialog open={open} close={(a) => { setOpen(null); open.done(a); }} /> : null}
    </DialogCtx.Provider>
  );
}

export function Seg<K extends string>({ options, value, onChange }: {
  options: { key: K; label: string }[]; value: K; onChange(v: K): void;
}) {
  return (
    <Row>
      {options.map((o) => <Btn key={o.key} flex kind={value === o.key ? 'picked' : 'plain'} label={o.label} onPress={() => onChange(o.key)} />)}
    </Row>
  );
}

export function Card({ children, tone, onPress }: { children: React.ReactNode; tone?: 'warn' | 'good' | 'quiet'; onPress?(): void }) {
  const { colors } = useApp();
  const style = {
    backgroundColor: tone === 'quiet' ? undefined : colors.card, borderRadius: 14, padding: 14, gap: 4,
    borderWidth: tone === 'quiet' ? 2 : tone === 'warn' ? 3 : 0,
    borderColor: tone === 'warn' ? colors.warn : colors.border,
  };
  return onPress
    ? <Pressable accessibilityRole="button" onPress={onPress} style={({ pressed }) => [style, { opacity: pressed ? 0.7 : 1 }]}>{children}</Pressable>
    : <View style={style}>{children}</View>;
}

export const PERIOD_OPTIONS: { key: Period; label: string }[] = [{ key: 'day', label: 'Day' }, { key: 'month', label: 'Month' }, { key: 'year', label: 'Year' }];

/** A small "?" that explains the screen in two plain lines. */
export function HelpButton({ title, text }: { title: string; text: string }) {
  const { colors, size } = useApp();
  const { notify } = useDialog();
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={`Help: ${title}`} onPress={() => notify(title, text)}
      style={{ width: size(44), height: size(44), borderRadius: size(22), borderWidth: 2, borderColor: colors.link, alignItems: 'center', justifyContent: 'center' }}>
      <T bold color={colors.link}>?</T>
    </Pressable>
  );
}
export const TitleRow = ({ title, help }: { title: string; help: string }) => (
  <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
    <T size={30} bold>{title}</T>
    <HelpButton title={title} text={help} />
  </View>
);

/** One row of a clean table: the name takes the space, the numbers line up on the right. */
export function TableRow({ cols, head, odd }: { cols: string[]; head?: boolean; odd?: boolean }) {
  const { colors } = useApp();
  return (
    <View style={{ flexDirection: 'row', gap: 8, paddingVertical: 10, paddingHorizontal: 12, alignItems: 'center',
      backgroundColor: head ? colors.picked : odd ? colors.card : undefined, borderBottomWidth: 1, borderColor: colors.border + '66' }}>
      {cols.map((c, i) => (
        <T key={i} bold={head || i === cols.length - 1} size={head ? 16 : 19} color={head ? colors.muted : undefined}
          style={i === 0 ? { flex: 1 } : { minWidth: 80, textAlign: 'right' }}>{c}</T>
      ))}
    </View>
  );
}
export const Table = ({ children }: { children: React.ReactNode }) => {
  const { colors } = useApp();
  return <View style={{ borderRadius: 14, overflow: 'hidden', borderWidth: 2, borderColor: colors.border }}>{children}</View>;
};
