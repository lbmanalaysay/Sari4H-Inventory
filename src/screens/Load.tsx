import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Image, View } from 'react-native';
import { useApp, useDb } from '../app-context';
import { fmtDate, fmtTime, moneyInput, parseMoney, peso } from '../format';
import {
  amountForBudget, cashDue, findRef, getWallets, KIND_LABEL, loadBetween, LoadKind, LoadTx, lowWallets, normalizeNumber, PROVIDERS, Provider,
  providerLabel, recordLoad, setWallet, suggestFee, voidLoad, Wallet, walletDelta, walletOf,
} from '../load';
import { usePin } from '../pin-ui';
import { deletePhotos, photoUri, pickPhoto } from '../photos';
import { getPerson, limitState, PersonSummary } from '../utang';
import { Btn, Card, Field, Page, Row, Seg, T, useDialog } from '../ui';
import { PersonPicker } from './PersonPicker';
import { holdLoad } from '../pending';

const LOAD_AMOUNTS = [10, 20, 30, 50, 100, 150, 200, 300, 500];
const GCASH_AMOUNTS = [100, 200, 500, 1000, 2000, 3000, 5000];

export function LoadPage({ onClose }: { onClose(): void }) {
  const db = useDb();
  const { colors, settings } = useApp();
  const { confirm, notify } = useDialog();
  const { requirePin } = usePin();
  const [tab, setTab] = useState<'load' | 'gcash'>('load');
  const [gkind, setGkind] = useState<'cashin' | 'cashout'>('cashin');
  const [provider, setProvider] = useState<Provider>('smart');
  const [number, setNumber] = useState('');
  const [amount, setAmount] = useState('');
  const [fee, setFee] = useState('');
  const [feeEdited, setFeeEdited] = useState(false);
  const [ref, setRef] = useState('');
  const [receipt, setReceipt] = useState<string | null>(null);
  const [note, setNote] = useState('');
  const [person, setPerson] = useState<PersonSummary | null>(null);
  const [picking, setPicking] = useState(false);
  const [wallets, setWallets] = useState<Wallet[]>([]);
  const [today, setToday] = useState<LoadTx[]>([]);
  const [editing, setEditing] = useState(false);
  const [viewing, setViewing] = useState<string | null>(null);
  const made = useRef<string[]>([]); // receipt files created and not yet saved
  const busy = useRef(false);

  const kind: LoadKind = tab === 'load' ? 'load' : gkind;
  const prov: Provider = tab === 'gcash' ? 'gcash' : provider;
  const amt = parseMoney(amount) ?? 0;
  const feeValue = fee.trim() === '' ? 0 : parseMoney(fee);
  const rules = {
    loadMarkup: settings.loadMarkup, feeStep: settings.feeStep, feePerStep: settings.feePerStep,
    loadPct: settings.loadPct, gcashPct: settings.gcashPct, minBelow: settings.minBelow, minMargin: settings.minMargin,
  };
  const [budget, setBudget] = useState('');
  const onBudget = (t: string) => {
    setBudget(t);
    const b = parseMoney(t);
    if (!b || b <= 0) return;
    const r = amountForBudget(kind, b, rules);
    setAmount(r ? String(r.amount / 100) : '');
    setFeeEdited(false);
  };

  const reload = useCallback(async () => {
    const d = new Date();
    const from = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
    setWallets(await getWallets(db));
    setToday(await loadBetween(db, from, from + 86400000));
  }, [db]);
  useEffect(() => { reload(); }, [reload]);
  useEffect(() => { if (!feeEdited) setFee(String(suggestFee(kind, amt, rules) / 100)); },
    [kind, amt, feeEdited, settings.loadMarkup, settings.feeStep, settings.feePerStep, settings.loadPct, settings.gcashPct, settings.minBelow, settings.minMargin]); // eslint-disable-line react-hooks/exhaustive-deps

  const due = feeValue === null ? null : cashDue(kind, amt, feeValue);
  const wallet = wallets.find((w) => w.key === walletOf(kind, prov));
  const after = wallet && feeValue !== null && amt ? wallet.balance + walletDelta(kind, amt, feeValue) : null;
  const low = lowWallets(wallets);
  const needsProof = prov === 'gcash';

  const addReceipt = async (source: 'camera' | 'gallery') => {
    try {
      const p = await pickPhoto(source, { square: false, size: 1080, thumb: false });
      if (!p) return;
      if (receipt) deletePhotos(receipt);
      made.current.push(p.photo);
      setReceipt(p.photo);
    } catch (e) { notify('Receipt not added', (e as Error).message); }
  };
  const close = async () => {
    if ((amount || ref || receipt) && !(await confirm('Leave without saving?', 'What you typed will be lost.', 'Leave'))) return;
    deletePhotos(...made.current);
    onClose();
  };

  const save = async (asUtang: PersonSummary | null) => {
    if (busy.current) return;
    busy.current = true;
    try {
      if (feeValue === null) throw new Error('Please check the fee.');
      if (!amt) throw new Error('Please type the amount.');
      if (asUtang) {
        const lim = limitState(asUtang, amt + feeValue);
        if (lim === 'over' && !(await confirm('Over the limit', `${asUtang.name} would owe more than the ${peso(asUtang.limit_amount!)} limit. Add anyway?`, 'Add anyway'))) { busy.current = false; return; }
      }
      if (ref.trim()) {
        const same = await findRef(db, ref);
        if (same && !(await confirm('Same reference number', `This reference number was already saved on ${fmtDate(same.created_at)} for ${peso(same.amount)}. Save it again?`, 'Save again'))) { busy.current = false; return; }
      }
      await recordLoad(db, {
        kind, provider: prov, number: number.trim() || null, amount: amt, fee: feeValue, ref: ref.trim() || null,
        receipt, note: note.trim() || null, personId: asUtang?.id ?? null,
      });
      made.current = [];
      const next = cashDue(kind, amt, feeValue);
      setAmount(''); setBudget(''); setNumber(''); setRef(''); setReceipt(null); setNote(''); setFeeEdited(false); setPerson(null);
      await reload();
      notify('Saved', asUtang ? `Added to the utang of ${asUtang.name}.` : next < 0 ? `Give the customer ${peso(-next)} in cash.` : `Collect ${peso(next)} in cash.`);
    } catch (e) {
      notify('Not saved', (e as Error).message);
    }
    busy.current = false;
  };

  const setAside = async () => {
    if (busy.current) return;
    busy.current = true;
    try {
      if (feeValue === null) throw new Error('Please check the fee.');
      await holdLoad(db, { kind, provider: prov, number: number.trim() || null, amount: amt, fee: feeValue, ref: null, receipt: null, note: note.trim() || null, personId: null }, note);
      setAmount(''); setBudget(''); setNumber(''); setNote(''); setFeeEdited(false);
      notify('Saved as pending', 'Open Pending orders on the Sell screen when the customer pays.');
    } catch (e) { notify('Not saved', (e as Error).message); }
    busy.current = false;
  };

  const cancel = async (t: LoadTx) => {
    if (!(await requirePin())) return;
    if (!(await confirm('Cancel this?', `${KIND_LABEL[t.kind]} ${peso(t.amount)} will be removed and the wallet balance restored.`, 'Yes, cancel it', 'Keep it'))) return;
    try { await voidLoad(db, t.id); await reload(); } catch (e) { notify('Not cancelled', (e as Error).message); }
  };

  return (
    <Page title="Load and GCash" onClose={close}
      footer={
        <>
          <Btn kind="go" height={64} label={kind === 'cashout' ? 'Save (give cash)' : 'Save (cash)'} disabled={!amt || due === null} onPress={() => save(null)} />
          {kind === 'load' && prov !== 'gcash' ? <Btn label="Save as pending (not paid yet)" disabled={!amt || due === null} onPress={setAside} /> : null}
          {kind !== 'cashout' ? <Btn kind="danger" label="Put on utang" disabled={!amt || due === null} onPress={() => (person ? save(person) : setPicking(true))} /> : null}
        </>
      }>
      <Card>
        <Row>
          {wallets.map((w) => (
            <View key={w.key} style={{ flex: 1 }}>
              <T size={14} color={colors.muted}>{providerLabel(w.key)}</T>
              <T size={16} bold color={w.balance <= w.low_at ? colors.warn : colors.text}>{peso(w.balance)}</T>
            </View>
          ))}
        </Row>
        {low.length ? <T bold color={colors.warn}>Low balance: {low.map((w) => providerLabel(w.key)).join(', ')}</T> : null}
        <Btn label="Set wallet balances" onPress={async () => { if (await requirePin()) setEditing(true); }} />
      </Card>
      <Seg options={[{ key: 'load', label: 'E-load' }, { key: 'gcash', label: 'GCash' }]} value={tab} onChange={(t) => { setTab(t); setFeeEdited(false); }} />
      {tab === 'load' ? (
        <Row>{PROVIDERS.map((p) => <Btn key={p.key} flex kind={provider === p.key ? 'picked' : 'plain'} label={p.label} onPress={() => setProvider(p.key)} />)}</Row>
      ) : (
        <Seg options={[{ key: 'cashin', label: 'Cash In' }, { key: 'cashout', label: 'Cash Out' }]} value={gkind} onChange={(k) => { setGkind(k); setFeeEdited(false); }} />
      )}
      {tab === 'load' && prov === 'gcash' ? <T color={colors.muted}>Load bought through GCash comes out of your GCash balance.</T> : null}
      <Field label={kind === 'load' ? 'Mobile number' : 'Mobile number (optional)'} value={number} onChangeText={setNumber} keyboardType="phone-pad" placeholder="0917 123 4567" />
      {number.trim() && !normalizeNumber(number) ? <T color={colors.warn}>This number looks incomplete.</T> : null}
      <T bold>Amount</T>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
        {(tab === 'load' ? LOAD_AMOUNTS : GCASH_AMOUNTS).map((a) => (
          <View key={a} style={{ minWidth: '22%', flexGrow: 1 }}><Btn height={54} kind={amt === a * 100 ? 'picked' : 'plain'} label={`₱${a}`} onPress={() => { setAmount(String(a)); setBudget(''); setFeeEdited(false); }} /></View>
        ))}
      </View>
      <Field label="Amount in pesos" value={amount} onChangeText={(t) => { setAmount(t); setBudget(''); setFeeEdited(false); }} keyboardType="decimal-pad" />
      <Field label="Or: the customer only has (pesos)" value={budget} onChangeText={onBudget} keyboardType="decimal-pad" placeholder="Example: 1000" />
      {budget && amt ? <T bold color={colors.go}>Load {peso(amt)}. The customer pays {peso(amt + (feeValue ?? 0))}.</T> : null}
      {budget && !amt && parseMoney(budget) ? <T color={colors.warn}>That is too small after your margin.</T> : null}
      <Field label={kind === 'load' ? 'Extra charge (your earning)' : 'Fee (your earning)'} value={fee}
        onChangeText={(t) => { setFee(t); setFeeEdited(true); }} keyboardType="decimal-pad" />
      {kind === 'load' ? <Field label="Promo or note (optional)" value={note} onChangeText={setNote} selectTextOnFocus={false} /> : null}
      <Card>
        {due === null ? <T color={colors.warn}>Please check the fee.</T> : (
          <>
            <T>{due < 0 ? 'Give the customer cash' : 'Collect in cash'}</T>
            <T size={40} bold color={due < 0 ? colors.warn : colors.go}>{peso(Math.abs(due))}</T>
          </>
        )}
        {after !== null ? <T size={15} color={after < 0 ? colors.warn : colors.muted} bold={after < 0}>{providerLabel(walletOf(kind, prov))} balance after: {peso(after)}{after < 0 ? ' (may be too low)' : ''}</T> : null}
      </Card>
      {kind === 'cashout' ? <T color={colors.muted}>Cash out: the customer sends the amount plus your fee to your GCash, and you hand over the amount in cash.</T> : null}
      <Field label={needsProof ? 'Reference number' : 'Reference number (optional)'} value={ref} onChangeText={setRef} autoCapitalize="characters" />
      <Row>
        <Btn flex label={receipt ? 'Change screenshot' : 'Add screenshot'} onPress={() => addReceipt('gallery')} />
        <Btn flex label="Take photo" onPress={() => addReceipt('camera')} />
      </Row>
      {receipt ? <Row><Btn flex label="View" onPress={() => setViewing(receipt)} /><Btn flex label="Remove" onPress={() => { deletePhotos(receipt); made.current = made.current.filter((n) => n !== receipt); setReceipt(null); }} /></Row> : null}
      {needsProof ? <T color={colors.muted}>For GCash, add the reference number or the receipt screenshot (or both).</T> : null}
      {person ? <T>Utang of: <T bold>{person.name}</T></T> : null}

      <T size={22} bold style={{ marginTop: 10 }}>Today</T>
      {!today.length ? <T color={colors.muted}>Nothing yet today.</T> : null}
      {today.map((t) => (
        <Card key={t.id} tone={t.voided_at ? 'quiet' : undefined}>
          <T bold color={t.voided_at ? colors.muted : colors.text}>
            {fmtTime(t.created_at)}  {KIND_LABEL[t.kind]}{t.kind === 'load' ? ` ${providerLabel(t.provider)}` : ''}  {peso(t.amount)}{t.voided_at ? '  (cancelled)' : ''}
          </T>
          <T color={colors.muted}>
            Fee {peso(t.fee)}{t.number ? `  ${t.number}` : ''}{t.ref ? `  Ref ${t.ref}` : ''}{t.person_name ? `  Utang: ${t.person_name}` : ''}
          </T>
          {t.receipt ? <Btn label="View receipt" onPress={() => setViewing(t.receipt)} /> : null}
          {t.voided_at ? null : <Btn label="Cancel this" onPress={() => cancel(t)} />}
        </Card>
      ))}

      {picking ? (
        <PersonPicker onClose={() => setPicking(false)} onPick={async (p) => {
          setPicking(false);
          const fresh = await getPerson(db, p.id);
          setPerson(fresh);
          if (fresh) save(fresh);
        }} />
      ) : null}
      {editing ? <WalletsPage wallets={wallets} onClose={() => setEditing(false)} onSaved={() => { setEditing(false); reload(); }} /> : null}
      {viewing ? (
        <Page title="Receipt" onClose={() => setViewing(null)}>
          <Image source={{ uri: photoUri(viewing) }} style={{ width: '100%', aspectRatio: 0.55 }} resizeMode="contain" />
        </Page>
      ) : null}
    </Page>
  );
}

function WalletsPage({ wallets, onClose, onSaved }: { wallets: Wallet[]; onClose(): void; onSaved(): void }) {
  const db = useDb();
  const { notify } = useDialog();
  const [vals, setVals] = useState(() => Object.fromEntries(wallets.map((w) => [w.key, { bal: moneyInput(w.balance), low: moneyInput(w.low_at) }])));
  const save = async () => {
    try {
      for (const w of wallets) {
        const bal = parseMoney(vals[w.key].bal), low = parseMoney(vals[w.key].low);
        if (bal === null || low === null) throw new Error(`Please check the numbers for ${providerLabel(w.key)}.`);
        await setWallet(db, w.key, bal, low);
      }
      onSaved();
    } catch (e) { notify('Not saved', (e as Error).message); }
  };
  const set = (k: Provider, f: 'bal' | 'low') => (t: string) => setVals((v) => ({ ...v, [k]: { ...v[k], [f]: t } }));
  return (
    <Page title="Wallet balances" onClose={onClose} footer={<Btn kind="go" height={64} label="Save" onPress={save} />}>
      <T>Type what is in each wallet now. The app adds and subtracts as you sell. When you top up, type the new total.</T>
      {wallets.map((w) => (
        <View key={w.key} style={{ gap: 8 }}>
          <T bold size={20}>{providerLabel(w.key)}</T>
          <Field label="Balance now" value={vals[w.key].bal} onChangeText={set(w.key, 'bal')} keyboardType="decimal-pad" />
          <Field label="Warn me when it is at or below" value={vals[w.key].low} onChangeText={set(w.key, 'low')} keyboardType="decimal-pad" />
        </View>
      ))}
    </Page>
  );
}
