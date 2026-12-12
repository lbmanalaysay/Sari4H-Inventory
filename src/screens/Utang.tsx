import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Pressable, ScrollView, Share, View } from 'react-native';
import { useApp, useDb } from '../app-context';
import { daysSince, fmtDate, groupLabel, moneyInput, parseMoney, peso, Period } from '../format';
import { usePin } from '../pin-ui';
import { deletePhotos, pickPhoto } from '../photos';
import { usePhotoTaker } from './PhotoTaker';
import { Btn, Card, Field, Page, PERIOD_OPTIONS, Photo, Row, Seg, T, useDialog, TitleRow } from '../ui';
import {
  addManualDebt, addPersonPhoto, cancelPayment, listPersonPhotos, PersonPhoto, removePersonPhoto, setPersonPhoto, DebtEntry, getPerson, isOverdue, limitState, listPersons, Payment, personHistory,
  PersonSummary, recordPayment, removePerson, savePerson, statementText, totalOwed, voidEntry,
} from '../utang';

export function Utang({ onAddItems }: { onAddItems(p: { id: number; name: string }): void }) {
  const db = useDb();
  const { colors, settings } = useApp();
  const [people, setPeople] = useState<PersonSummary[]>([]);
  const [open, setOpen] = useState<number | null>(null);
  const [adding, setAdding] = useState(false);
  const [version, setVersion] = useState(0);
  const refresh = useCallback(() => setVersion((v) => v + 1), []);
  useEffect(() => { listPersons(db).then(setPeople); }, [db, version]);

  const now = Date.now();
  const owing = people.filter((p) => p.balance > 0).sort((a, b) => b.balance - a.balance);
  const clear = people.filter((p) => p.balance === 0);
  const soon = owing.filter((p) => isOverdue(p, settings.remindDays, now));

  const card = (p: PersonSummary) => {
    const lim = limitState(p);
    return (
      <Card key={p.id} onPress={() => setOpen(p.id)}>
        <Row>
          <T bold size={22} style={{ flex: 1 }}>{p.name}</T>
          <T bold size={26} color={colors.danger}>{peso(p.balance)}</T>
        </Row>
        {p.oldest_unpaid ? <T color={colors.muted}>Oldest unpaid: {fmtDate(p.oldest_unpaid)} ({daysSince(p.oldest_unpaid, now)} days)</T> : null}
        {lim === 'over' ? <T bold color={colors.warn}>Over the {peso(p.limit_amount!)} limit</T> : null}
        {lim === 'near' ? <T bold color={colors.warn}>Near the {peso(p.limit_amount!)} limit</T> : null}
      </Card>
    );
  };

  return (
    <ScrollView contentContainerStyle={{ padding: 16, gap: 12 }}>
      <TitleRow title="Utang" help="Tap a name to see what they owe, record a payment or add items. Payments cover the oldest items first. Paid people are greyed out as history." />
      <View style={{ backgroundColor: colors.card, borderRadius: 14, padding: 16 }}>
        <T>Total unpaid</T>
        <T size={46} bold color={colors.danger}>{peso(totalOwed(people))}</T>
      </View>
      <Btn kind="accent" height={60} label="Add person" onPress={() => setAdding(true)} />
      {soon.length ? (
        <Card tone="warn">
          <T bold size={20} color={colors.warn}>Collect soon ({settings.remindDays}+ days)</T>
          {soon.map((p) => <T key={p.id}>{p.name}: {peso(p.balance)}, since {fmtDate(p.oldest_unpaid!)}</T>)}
        </Card>
      ) : null}
      {owing.map(card)}
      {!owing.length ? <T color={colors.muted}>No one owes anything right now.</T> : null}
      {clear.length ? <T size={20} bold color={colors.muted}>Fully paid</T> : null}
      {clear.map((p) => (
        <Card key={p.id} tone="quiet" onPress={() => setOpen(p.id)}>
          <Row>
            <T bold size={21} color={colors.muted} style={{ flex: 1 }}>{p.name}</T>
            <T color={colors.muted}>{p.entries ? (p.last_paid ? `Paid ${fmtDate(p.last_paid)}` : 'Paid') : 'No utang yet'}</T>
          </Row>
        </Card>
      ))}
      {adding ? <PersonForm onClose={() => setAdding(false)} onSaved={() => { setAdding(false); refresh(); }} /> : null}
      {open !== null ? (
        <PersonPage id={open} onClose={() => { setOpen(null); refresh(); }}
          onAddItems={(p) => { setOpen(null); onAddItems(p); }} />
      ) : null}
    </ScrollView>
  );
}

function PersonForm({ person, onClose, onSaved }: { person?: PersonSummary; onClose(): void; onSaved(): void }) {
  const db = useDb();
  const { notify, confirm } = useDialog();
  const [name, setName] = useState(person?.name ?? '');
  const [phone, setPhone] = useState(person?.phone ?? '');
  const [limit, setLimit] = useState(person?.limit_amount ? moneyInput(person.limit_amount) : '');
  const [pic, setPic] = useState({ photo: person?.photo ?? null, thumb: person?.thumb ?? null });
  const made = React.useRef<string[]>([]);
  const taker = usePhotoTaker();
  const takePic = async (source: 'camera' | 'gallery') => {
    try {
      const p = await taker.take(source, { size: 600 });
      if (!p) return;
      made.current.push(p.photo); if (p.thumb) made.current.push(p.thumb);
      setPic(p);
    } catch (e) { notify('Photo not added', (e as Error).message); }
  };
  const close = () => { deletePhotos(...made.current); onClose(); };
  const save = async () => {
    try {
      const lim = limit.trim() ? parseMoney(limit) : null;
      if (limit.trim() && lim === null) throw new Error('Please check the utang limit.');
      const id = await savePerson(db, { name, phone, limit_amount: lim }, person?.id);
      if (pic.photo !== (person?.photo ?? null)) {
        await setPersonPhoto(db, id, pic.photo, pic.thumb);
        deletePhotos(...made.current.filter((n) => n !== pic.photo && n !== pic.thumb), person?.photo ?? null, person?.thumb ?? null);
      }
      onSaved();
    } catch (e) { notify('Not saved', (e as Error).message); }
  };
  const remove = async () => {
    if (!(await confirm('Remove this person?', `"${person!.name}" will be hidden from the list. Their past sales stay in the reports.`, 'Remove'))) return;
    try { await removePerson(db, person!.id); onSaved(); } catch (e) { notify('Not removed', (e as Error).message); }
  };
  return (
    <Page title={person ? 'Edit person' : 'Add person'} onClose={close}
      footer={<Btn kind="go" height={64} label="Save" onPress={save} />}>
      <View style={{ alignItems: 'center' }}><Photo name={pic.photo} size={140} /></View>
      <Row>
        <Btn flex label="Take photo" onPress={() => takePic('camera')} />
        <Btn flex label="From gallery" onPress={() => takePic('gallery')} />
      </Row>
      {pic.photo ? <Btn label="Remove photo" onPress={() => setPic({ photo: null, thumb: null })} /> : null}
      <Field label="Name" value={name} onChangeText={setName} selectTextOnFocus={false} />
      <Field label="Phone (optional)" value={phone} onChangeText={setPhone} keyboardType="phone-pad" />
      <Field label="Utang limit in pesos (optional)" value={limit} onChangeText={setLimit} keyboardType="decimal-pad" />
      {person ? <Btn kind="danger" label="Remove person" onPress={remove} /> : null}
      {taker.element}
    </Page>
  );
}

type Row_ = { type: 'entry'; t: number; id: number; e: DebtEntry } | { type: 'payment'; t: number; id: number; p: Payment };

function PersonPage({ id, onClose, onAddItems }: { id: number; onClose(): void; onAddItems(p: { id: number; name: string }): void }) {
  const db = useDb();
  const { colors } = useApp();
  const { confirm, notify } = useDialog();
  const { requirePin } = usePin();
  const [person, setPerson] = useState<PersonSummary | null>(null);
  const [rows, setRows] = useState<Row_[]>([]);
  const [group, setGroup] = useState<Period>('day');
  const [sub, setSub] = useState<'pay' | 'manual' | 'edit' | 'photos' | null>(null);
  const [viewing, setViewing] = useState<string | null>(null);
  const [version, setVersion] = useState(0);
  const reload = () => setVersion((v) => v + 1);

  useEffect(() => {
    (async () => {
      const p = await getPerson(db, id);
      const h = await personHistory(db, id);
      setPerson(p);
      setRows([
        ...h.entries.map((e): Row_ => ({ type: 'entry', t: e.created_at, id: e.id, e })),
        ...h.payments.map((y): Row_ => ({ type: 'payment', t: y.created_at, id: y.id, p: y })),
      ].sort((a, b) => b.t - a.t || (a.type === b.type ? b.id - a.id : a.type === 'payment' ? -1 : 1)));
    })();
  }, [db, id, version]);

  const groups = useMemo(() => {
    const out: { key: string; rows: Row_[] }[] = [];
    for (const r of rows) {
      const key = groupLabel(group, r.t);
      const last = out[out.length - 1];
      if (last && last.key === key) last.rows.push(r); else out.push({ key, rows: [r] });
    }
    return out;
  }, [rows, group]);

  if (!person) return null;
  const lim = limitState(person);

  const shareStatement = async () => {
    const h = await personHistory(db, id);
    try { await Share.share({ message: statementText(person, h.entries, h.payments) }); } catch { /* closed without sharing */ }
  };
  const cancelRow = async (r: Row_) => {
    if (!(await requirePin())) return;
    try {
      if (r.type === 'payment') {
        if (!(await confirm('Cancel this payment?', `${peso(r.p.amount)} will be added back to the utang.`, 'Cancel payment'))) return;
        await cancelPayment(db, r.p.id);
      } else {
        if (!(await confirm('Cancel this item?', `"${r.e.description}" will be taken off the utang.`, 'Cancel item'))) return;
        await voidEntry(db, r.e.id);
      }
      reload();
    } catch (e) { notify('Not cancelled', (e as Error).message); }
  };

  return (
    <Page title={person.name} onClose={onClose}
      footer={<>
        <Btn kind="go" height={62} label="Record payment" disabled={!person.balance} onPress={() => setSub('pay')} />
        <Row>
          <Btn flex kind="accent" label="Add items" onPress={() => onAddItems({ id: person.id, name: person.name })} />
          <Btn flex label="Other amount" onPress={() => setSub('manual')} />
        </Row>
        <Row>
          <Btn flex label="Share statement" onPress={shareStatement} />
          <Btn flex label="Edit person" onPress={() => setSub('edit')} />
        </Row>
      </>}>
      <View style={{ backgroundColor: colors.card, borderRadius: 14, padding: 14 }}>
        <T>Balance</T>
        <T size={44} bold color={person.balance ? colors.danger : colors.go}>{peso(person.balance)}</T>
        {person.limit_amount ? <T color={lim === 'over' || lim === 'near' ? colors.warn : colors.muted} bold={lim !== 'ok'}>Limit {peso(person.limit_amount)}{lim === 'over' ? ' (over the limit)' : lim === 'near' ? ' (almost at the limit)' : ''}</T> : null}
        {person.phone ? <T color={colors.muted}>{person.phone}</T> : null}
        {person.photo ? <View style={{ marginTop: 8, alignItems: 'flex-start' }}><Pressable accessibilityRole="button" accessibilityLabel="View photo" onPress={() => setViewing(person.photo!)}><Photo name={person.thumb ?? person.photo} size={90} /></Pressable></View> : null}
      </View>
      <Btn label="Photos of this person and family" onPress={() => setSub('photos')} />
      <Seg options={PERIOD_OPTIONS} value={group} onChange={(k) => setGroup(k)} />
      {!groups.length ? <T color={colors.muted}>Nothing recorded yet.</T> : null}
      {groups.map((g) => {
        const charged = g.rows.reduce((s, r) => s + (r.type === 'entry' ? r.e.amount : 0), 0);
        const paid = g.rows.reduce((s, r) => s + (r.type === 'payment' ? r.p.amount : 0), 0);
        return (
          <View key={g.key} style={{ gap: 8 }}>
            <T bold color={colors.muted}>{g.key}{group === 'day' ? '' : `  |  charged ${peso(charged)}, paid ${peso(paid)}`}</T>
            {g.rows.map((r) => r.type === 'payment' ? (
              <Pressable key={'p' + r.id} accessibilityRole="button" onPress={() => cancelRow(r)}
                style={{ flexDirection: 'row', justifyContent: 'space-between', backgroundColor: colors.go + '30', borderRadius: 12, padding: 14 }}>
                <T color={colors.go} bold>Payment{r.p.note ? ` (${r.p.note})` : ''}{r.p.photo ? ' (photo)' : ''}{group === 'day' ? '' : `, ${fmtDate(r.t)}`}</T>
                <T color={colors.go} bold>-{peso(r.p.amount)}</T>
              </Pressable>
            ) : (
              <Pressable key={'e' + r.id} accessibilityRole="button" onPress={() => cancelRow(r)}
                style={{ flexDirection: 'row', justifyContent: 'space-between', gap: 8, borderRadius: 12, padding: 14,
                  backgroundColor: r.e.paid >= r.e.amount ? undefined : colors.card, borderWidth: r.e.paid >= r.e.amount ? 2 : 0, borderColor: colors.border }}>
                <View style={{ flex: 1 }}>
                  <T color={r.e.paid >= r.e.amount ? colors.muted : colors.text} style={{ textDecorationLine: r.e.paid >= r.e.amount ? 'line-through' : 'none' }}>
                    {r.e.description}{group === 'day' ? '' : `, ${fmtDate(r.t)}`}
                  </T>
                  {r.e.paid >= r.e.amount ? <T size={15} color={colors.muted}>Paid</T>
                    : r.e.paid > 0 ? <T size={15} color={colors.warn}>Paid {peso(r.e.paid)}, {peso(r.e.amount - r.e.paid)} left</T> : null}
                </View>
                <T bold color={r.e.paid >= r.e.amount ? colors.muted : colors.text}>{peso(r.e.amount)}</T>
              </Pressable>
            ))}
          </View>
        );
      })}
      {rows.filter((r): r is Extract<Row_, { type: 'payment' }> => r.type === 'payment' && !!r.p.photo).slice(0, 5).map((r) => (
        <Btn key={'v' + r.id} label={`View photo of the ${peso(r.p.amount)} payment`} onPress={() => setViewing(r.p.photo!)} />
      ))}
      <T size={15} color={colors.muted}>Tap an item or a payment to cancel it.</T>
      {sub === 'photos' ? <PhotosPage person={person} onClose={() => { setSub(null); reload(); }} /> : null}
      {viewing ? <Page title="Photo" onClose={() => setViewing(null)}><View style={{ alignItems: 'center' }}><Photo name={viewing} size={340} /></View></Page> : null}
      {sub === 'pay' ? <PayPage person={person} onClose={() => setSub(null)} onDone={() => { setSub(null); reload(); }} /> : null}
      {sub === 'manual' ? <ManualPage person={person} onClose={() => setSub(null)} onDone={() => { setSub(null); reload(); }} /> : null}
      {sub === 'edit' ? <PersonForm person={person} onClose={() => setSub(null)} onSaved={() => { setSub(null); reload(); if (person.balance === 0) onClose(); }} /> : null}
    </Page>
  );
}

function PayPage({ person, onClose, onDone }: { person: PersonSummary; onClose(): void; onDone(): void }) {
  const db = useDb();
  const { colors } = useApp();
  const { notify } = useDialog();
  const [amount, setAmount] = useState('');
  const [note, setNote] = useState('');
  const [proof, setProof] = useState<string | null>(null);
  const addProof = async (source: 'camera' | 'gallery') => {
    try {
      const p = await pickPhoto(source, { square: false, size: 1080, thumb: false });
      if (!p) return;
      if (proof) deletePhotos(proof);
      setProof(p.photo);
    } catch (e) { notify('Photo not added', (e as Error).message); }
  };
  const a = parseMoney(amount);
  const ok = !!a && a > 0 && a <= person.balance;
  const save = async () => {
    try { await recordPayment(db, person.id, a!, note, Date.now(), proof); onDone(); } catch (e) { notify('Payment not saved', (e as Error).message); }
  };
  return (
    <Page title="Record payment" onClose={() => { deletePhotos(proof); onClose(); }} footer={<Btn kind="go" height={64} label="Save payment" disabled={!ok} onPress={save} />}>
      <T>Balance of {person.name}</T>
      <T size={36} bold color={colors.danger}>{peso(person.balance)}</T>
      <Btn kind="accent" label={`Pay everything (${peso(person.balance)})`} onPress={() => setAmount(moneyInput(person.balance))} />
      <Field label="Amount paid" value={amount} onChangeText={setAmount} keyboardType="decimal-pad" />
      <Field label="Note (optional)" value={note} onChangeText={setNote} selectTextOnFocus={false} />
      <T bold>Proof of payment (optional)</T>
      <Row>
        <Btn flex label={proof ? 'Change photo' : 'Add photo'} onPress={() => addProof('gallery')} />
        <Btn flex label="Take photo" onPress={() => addProof('camera')} />
      </Row>
      {proof ? <View style={{ alignItems: 'center' }}><Photo name={proof} size={120} /></View> : null}
      {a && a > person.balance ? <T color={colors.warn} bold>That is more than the balance.</T> : null}
      {ok ? <T size={20}>Balance after: <T size={24} bold>{peso(person.balance - a!)}</T></T> : null}
      <T color={colors.muted}>The oldest items are marked paid first.</T>
    </Page>
  );
}

function ManualPage({ person, onClose, onDone }: { person: PersonSummary; onClose(): void; onDone(): void }) {
  const db = useDb();
  const { notify } = useDialog();
  const [what, setWhat] = useState('');
  const [amount, setAmount] = useState('');
  const a = parseMoney(amount);
  const save = async () => {
    try { await addManualDebt(db, person.id, what, a ?? 0); onDone(); } catch (e) { notify('Not saved', (e as Error).message); }
  };
  return (
    <Page title="Add other amount" onClose={onClose} footer={<Btn kind="go" height={64} label="Add to utang" disabled={!what.trim() || !a} onPress={save} />}>
      <T>For something that is not in your items list, or an old utang.</T>
      <Field label="What is it for?" value={what} onChangeText={setWhat} selectTextOnFocus={false} />
      <Field label="Amount" value={amount} onChangeText={setAmount} keyboardType="decimal-pad" />
    </Page>
  );
}

/** Extra photos for a person, for example family members or representatives who can collect or pay. */
function PhotosPage({ person, onClose }: { person: PersonSummary; onClose(): void }) {
  const db = useDb();
  const { colors } = useApp();
  const { notify, confirm } = useDialog();
  const [list, setList] = useState<PersonPhoto[]>([]);
  const [label, setLabel] = useState('');
  const taker = usePhotoTaker();
  const reload = useCallback(() => { listPersonPhotos(db, person.id).then(setList); }, [db, person.id]);
  useEffect(reload, [reload]);
  const add = async (source: 'camera' | 'gallery') => {
    try {
      const p = await taker.take(source, { size: 700 });
      if (!p) return;
      await addPersonPhoto(db, person.id, label, p.photo, p.thumb);
      setLabel('');
      reload();
    } catch (e) { notify('Photo not added', (e as Error).message); }
  };
  const remove = async (p: PersonPhoto) => {
    if (!(await confirm('Remove this photo?', `"${p.label}" will be deleted.`, 'Remove'))) return;
    await removePersonPhoto(db, p.id);
    deletePhotos(p.photo, p.thumb);
    reload();
  };
  return (
    <Page title={`Photos of ${person.name}`} onClose={onClose}>
      <T color={colors.muted}>Add the person and the family or representatives who may collect or pay.</T>
      <Field label="Who is this? (example: Anak, Asawa)" value={label} onChangeText={setLabel} selectTextOnFocus={false} />
      <Row>
        <Btn flex kind="accent" label="Take photo" onPress={() => add('camera')} />
        <Btn flex label="From gallery" onPress={() => add('gallery')} />
      </Row>
      {!list.length ? <T color={colors.muted}>No extra photos yet.</T> : null}
      {list.map((p) => (
        <Card key={p.id}>
          <View style={{ alignItems: 'center' }}><Photo name={p.photo} size={220} /></View>
          <T bold>{p.label}</T>
          <Btn kind="danger" label="Remove photo" onPress={() => remove(p)} />
        </Card>
      ))}
      {taker.element}
    </Page>
  );
}
