import React, { useEffect, useState } from 'react';
import { ScrollView, View } from 'react-native';
import { SCALES, useApp, useDb } from '../app-context';
import { makeBackup, restoreBackup } from '../backup-files';
import { fmtDate, moneyInput, parseMoney } from '../format';
import { clearPin, loadPin, makePin, savePin, validPin } from '../pin';
import { usePin } from '../pin-ui';
import { photoStorage } from '../photos';
import { Btn, Field, Page, Row, T, useDialog, TitleRow } from '../ui';

export function Settings() {
  const db = useDb();
  const { settings: s, update, colors, feedback, restart } = useApp();
  const { confirm, notify } = useDialog();
  const { requirePin } = usePin();
  const [storage, setStorage] = useState(photoStorage);
  const [hasPin, setHasPin] = useState(false);
  const [pinPage, setPinPage] = useState(false);
  const [rules, setRules] = useState({
    markup: moneyInput(s.loadMarkup), step: moneyInput(s.feeStep), fee: moneyInput(s.feePerStep),
    remind: String(s.remindDays), expiry: String(s.expiryDays),
    loadPct: String(s.loadPct / 100), gcashPct: String(s.gcashPct / 100),
    minBelow: moneyInput(s.minBelow), minMargin: moneyInput(s.minMargin),
  });
  const [busy, setBusy] = useState(false);
  useEffect(() => { loadPin(db).then((p) => setHasPin(!!p)); }, [db, pinPage]);

  const stepper = (label: string, key: 'textStep' | 'buttonStep') => (
    <>
      <T bold>{label}: {s[key] + 1} of {SCALES.length}</T>
      <Row>
        <Btn flex label="Smaller" disabled={s[key] === 0} onPress={() => update({ [key]: s[key] - 1 })} />
        <Btn flex label="Bigger" disabled={s[key] === SCALES.length - 1} onPress={() => update({ [key]: s[key] + 1 })} />
      </Row>
    </>
  );

  const saveRules = () => {
    const markup = parseMoney(rules.markup || '0'), step = parseMoney(rules.step), fee = parseMoney(rules.fee || '0');
    const remind = Number(rules.remind), expiry = Number(rules.expiry);
    if (markup === null || fee === null || step === null || step <= 0) return notify('Not saved', 'Please check the peso amounts.');
    if (!Number.isInteger(remind) || remind < 1 || remind > 365 || !Number.isInteger(expiry) || expiry < 1 || expiry > 365) {
      return notify('Not saved', 'Days must be whole numbers from 1 to 365.');
    }
    const loadPct = Number(rules.loadPct || '0'), gcashPct = Number(rules.gcashPct || '0');
    const minBelow = parseMoney(rules.minBelow || '0'), minMargin = parseMoney(rules.minMargin || '0');
    if (!(loadPct >= 0 && loadPct <= 100) || !(gcashPct >= 0 && gcashPct <= 100)) return notify('Not saved', 'The percent must be from 0 to 100.');
    if (minBelow === null || minMargin === null) return notify('Not saved', 'Please check the minimum amounts.');
    update({
      loadMarkup: markup, feeStep: step, feePerStep: fee, remindDays: remind, expiryDays: expiry,
      loadPct: Math.round(loadPct * 100), gcashPct: Math.round(gcashPct * 100), minBelow, minMargin,
    });
    notify('Saved', 'Your prices and reminders were saved.');
  };

  const backup = async () => {
    if (busy) return;
    setBusy(true);
    try {
      await makeBackup(db);
      update({ lastBackup: Date.now() });
      await notify('Backup ready', 'Make sure you saved the file: choose Google Drive, or send it to yourself. A backup left only on this phone is lost if the phone is lost.');
    } catch (e) {
      notify('Backup failed', (e as Error).message);
    }
    setBusy(false);
  };

  const restore = async () => {
    if (busy || !(await requirePin())) return;
    if (!(await confirm('Restore a backup?', 'Everything now in the app (items, sales, utang, settings) will be replaced by the backup. This cannot be undone.', 'Choose backup file'))) return;
    setBusy(true);
    try {
      const done = await restoreBackup(db);
      if (done) {
        await notify('Backup restored', 'Your records are back.');
        restart();
        return;
      }
    } catch (e) {
      notify('Not restored', (e as Error).message);
    }
    setBusy(false);
  };

  const removePin = async () => {
    if (!(await requirePin())) return;
    if (!(await confirm('Remove the PIN?', 'Anyone using the phone will be able to open reports and cancel sales.', 'Remove PIN'))) return;
    await clearPin(db);
    setHasPin(false);
  };
  const setR = (k: keyof typeof rules) => (v: string) => setRules((r) => ({ ...r, [k]: v }));
  const old = !s.lastBackup || Date.now() - s.lastBackup > 7 * 86400000;

  return (
    <ScrollView contentContainerStyle={{ padding: 16, gap: 12 }} keyboardShouldPersistTaps="handled">
      <TitleRow title="Settings" help="Make text and buttons bigger here. Tap a group to open it. Please back up every week: it saves all your records and photos in one file." />

      <Group title="Looks and sound" open>
      <T size={22} bold>Look</T>
      <Row>
        <Btn flex kind={s.dark ? 'picked' : 'plain'} label="Dark" onPress={() => update({ dark: true })} />
        <Btn flex kind={s.dark ? 'plain' : 'picked'} label="Light" onPress={() => update({ dark: false })} />
      </Row>
      {stepper('Text size', 'textStep')}
      <T size={22}>Sample: Sardines ₱25.00</T>
      {stepper('Button size', 'buttonStep')}

      <T size={22} bold style={{ marginTop: 10 }}>Sound</T>
      <Btn label={`Scan sound: ${s.sound ? 'On' : 'Off'}`} onPress={() => update({ sound: !s.sound })} />
      <Btn label={`Vibration: ${s.vibrate ? 'On' : 'Off'}`} onPress={() => update({ vibrate: !s.vibrate })} />
      <Btn label="Test sound and vibration" onPress={feedback} />

      </Group>
      <Group title="Money rules and reminders">
      <T size={22} bold style={{ marginTop: 10 }}>Load, GCash and reminders</T>
      <Field label="Extra charge on every e-load (pesos)" value={rules.markup} onChangeText={setR('markup')} keyboardType="decimal-pad" />
      <Field label="GCash fee (pesos) ..." value={rules.fee} onChangeText={setR('fee')} keyboardType="decimal-pad" />
      <Field label="... for every this many pesos (or part of it)" value={rules.step} onChangeText={setR('step')} keyboardType="decimal-pad" />
      <Field label="Extra percent on e-load (%)" value={rules.loadPct} onChangeText={setR('loadPct')} keyboardType="decimal-pad" />
      <Field label="Extra percent on GCash cash in / out (%)" value={rules.gcashPct} onChangeText={setR('gcashPct')} keyboardType="decimal-pad" />
      <Field label="Small amounts: up to (pesos)" value={rules.minBelow} onChangeText={setR('minBelow')} keyboardType="decimal-pad" />
      <Field label="... earn at least (pesos)" value={rules.minMargin} onChangeText={setR('minMargin')} keyboardType="decimal-pad" />
      <T size={15} color={colors.muted}>Example: up to ₱100 earn at least ₱25, so a ₱10 transfer is charged ₱35. The extra is added to the flat charge and the GCash fee above. You can still change it on each transaction.</T>
      <Field label="Utang: remind me to collect after (days)" value={rules.remind} onChangeText={setR('remind')} keyboardType="number-pad" />
      <Field label="Warn about expiry (days before)" value={rules.expiry} onChangeText={setR('expiry')} keyboardType="number-pad" />
      <Btn kind="go" label="Save these" onPress={saveRules} />

      <T size={22} bold style={{ marginTop: 10 }}>Pending orders</T>
      <Btn kind={s.holdPending ? 'picked' : 'plain'} label={s.holdPending ? 'Pending orders hold the stock: Yes' : 'Pending orders hold the stock: No'} onPress={() => update({ holdPending: !s.holdPending })} />
      <T size={15} color={colors.muted}>Yes: items set aside are taken off the stock until paid or cancelled.</T>

      <T size={22} bold style={{ marginTop: 10 }}>Stock costs</T>
      <Btn kind={s.autoRaise ? 'picked' : 'plain'} label={s.autoRaise ? 'Raise the price by itself: Yes' : 'Raise the price by itself: No'} onPress={() => update({ autoRaise: !s.autoRaise })} />
      <T size={15} color={colors.muted}>When added stock costs more, Yes raises the selling price to keep your margin. No asks you first.</T>

      </Group>
      <Group title="Safety and backup">
      <T size={22} bold style={{ marginTop: 10 }}>PIN</T>
      <T color={colors.muted}>A PIN is asked before opening Reports, cancelling old sales, payments or load, deleting items, and restoring a backup.</T>
      {hasPin ? (
        <Row>
          <Btn flex label="Change PIN" onPress={async () => { if (await requirePin()) setPinPage(true); }} />
          <Btn flex kind="danger" label="Remove PIN" onPress={removePin} />
        </Row>
      ) : <Btn kind="accent" label="Set a PIN" onPress={() => setPinPage(true)} />}

      <T size={22} bold style={{ marginTop: 10 }}>Backup</T>
      <T color={old ? colors.warn : colors.muted} bold={old}>
        {s.lastBackup ? `Last backup: ${fmtDate(s.lastBackup)}` : 'No backup yet.'}{old ? ' Back up now.' : ''}
      </T>
      <Btn kind="accent" height={62} label="Back up now" disabled={busy} onPress={backup} />
      <Btn label="Restore from a backup" disabled={busy} onPress={restore} />
      <T size={15} color={colors.muted}>The backup file holds all items, photos, sales, utang, load and GCash records. Save it to Google Drive.</T>

      <T size={22} bold style={{ marginTop: 10 }}>Storage</T>
      <T>Saved pictures: {storage.count}, using {(storage.bytes / 1048576).toFixed(1)} MB</T>
      <Btn label="Refresh" onPress={() => setStorage(photoStorage())} />
      {pinPage ? <PinPage onClose={() => setPinPage(false)} /> : null}
      <View style={{ height: 20 }} />
      </Group>
    </ScrollView>
  );
}

function PinPage({ onClose }: { onClose(): void }) {
  const db = useDb();
  const { colors } = useApp();
  const { notify } = useDialog();
  const [pin, setPin] = useState('');
  const [again, setAgain] = useState('');
  const [code, setCode] = useState<string | null>(null);
  const save = async () => {
    if (!validPin(pin)) return notify('PIN', 'The PIN must be 4 to 6 numbers.');
    if (pin !== again) return notify('PIN', 'The two PINs are not the same.');
    const { record, recoveryCode } = makePin(pin);
    await savePin(db, record);
    setCode(recoveryCode);
  };
  if (code) {
    return (
      <Page title="Recovery code" onClose={onClose} footer={<Btn kind="go" height={64} label="I wrote it down" onPress={onClose} />}>
        <T>If you forget the PIN, this code lets you remove it. Write it on paper and keep it safe. It is shown only once.</T>
        <T size={44} bold color={colors.accent} style={{ textAlign: 'center', letterSpacing: 4 }}>{code.slice(0, 4)} {code.slice(4)}</T>
      </Page>
    );
  }
  return (
    <Page title="Set PIN" onClose={onClose} footer={<Btn kind="go" height={64} label="Save PIN" disabled={!pin || !again} onPress={save} />}>
      <Field label="New PIN (4 to 6 numbers)" value={pin} onChangeText={(t) => setPin(t.replace(/\D/g, ''))} keyboardType="number-pad" secureTextEntry maxLength={6} />
      <Field label="Type it again" value={again} onChangeText={(t) => setAgain(t.replace(/\D/g, ''))} keyboardType="number-pad" secureTextEntry maxLength={6} />
    </Page>
  );
}

/** A closed-by-default group, so the settings list stays short. */
function Group({ title, open: start = false, children }: { title: string; open?: boolean; children: React.ReactNode }) {
  const [open, setOpen] = useState(start);
  return (
    <View style={{ gap: 12 }}>
      <Btn kind={open ? 'picked' : 'plain'} height={60} label={`${title} (${open ? 'hide' : 'show'})`} onPress={() => setOpen(!open)} />
      {open ? children : null}
    </View>
  );
}
