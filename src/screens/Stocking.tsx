import React, { useCallback, useEffect, useState } from 'react';
import { Share, View } from 'react-native';
import { useApp, useDb } from '../app-context';
import { findByBarcode, Item, listDeleted, restoreItem, searchItems, unitWord } from '../db';
import { fmtDate, moneyInput, parseMoney, parseQty, peso, qtyText } from '../format';
import { usePin } from '../pin-ui';
import { lowStock } from '../reports';
import {
  applyMassPrice, buyListText, cashParts, CashParts, expectedCash, lastBought, lastCashCount, lastMassPrice, MassMode,
  previewMassPrice, restock, saveCashCount, setPrice, undoMassPrice,
} from '../stocking';
import { Btn, Card, Field, Page, Row, Seg, Table, TableRow, T, useDialog } from '../ui';
import { Scanner } from './Scanner';

interface Line { item: Item; qty: string; each: string; total: string }
const unitName = (i: Item) => unitWord(i.unit, false, true);

/** Add delivered stock: pick items, type how many arrived and what you paid. */
export function RestockPage({ initial, onClose }: { initial?: { item: Item; qty: number }[]; onClose(): void }) {
  const db = useDb();
  const { colors, settings } = useApp();
  const { confirm, notify } = useDialog();
  const [lines, setLines] = useState<Line[]>(() => (initial ?? []).map((x) => ({ item: x.item, qty: qtyText(x.qty), each: '', total: '' })));
  const [search, setSearch] = useState('');
  const [found, setFound] = useState<Item[]>([]);
  const [scanning, setScanning] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let cur = true;
    if (!search.trim()) { setFound([]); return; }
    searchItems(db, search).then((r) => { if (cur) setFound(r.slice(0, 5)); });
    return () => { cur = false; };
  }, [db, search]);

  const add = (item: Item) => {
    setLines((ls) => (ls.some((l) => l.item.id === item.id) ? ls : [...ls, { item, qty: '', each: '', total: '' }]));
    setSearch('');
  };
  const edit = (id: number, patch: Partial<Line>) => setLines((ls) => ls.map((l) => (l.item.id === id ? { ...l, ...patch } : l)));

  const save = async () => {
    if (busy) return;
    try {
      const rows = lines.map((l) => {
        const qty = parseQty(l.qty);
        if (!qty) throw new Error(`Please type how many "${l.item.name}" arrived.`);
        const each = l.each.trim() ? parseMoney(l.each) : null;
        const total = l.total.trim() ? parseMoney(l.total) : null;
        if ((l.each.trim() && each === null) || (l.total.trim() && total === null)) throw new Error(`Please check the cost of "${l.item.name}".`);
        return { itemId: l.item.id, qty, costEach: each, total: each === null ? total : null };
      });
      setBusy(true);
      const res = await restock(db, rows, settings.autoRaise);
      for (const r of res) {
        if (r.raisedTo) await notify('Price raised', `${r.name} now sells at ${peso(r.raisedTo)}.`);
        else if (r.costUp) {
          const c = r.costUp;
          if (await confirm(`${r.name}: cost went up`, `Cost ${peso(c.oldCost)} to ${peso(c.newCost)}. Raise the price from ${peso(c.price)} to ${peso(c.suggested)} to keep your usual margin?`, `Raise to ${peso(c.suggested)}`, `Keep ${peso(c.price)}`)) {
            await setPrice(db, r.itemId, c.suggested);
          }
        }
      }
      onClose();
    } catch (e) { notify('Not saved', (e as Error).message); } finally { setBusy(false); }
  };

  return (
    <Page title="Add stock" onClose={onClose}
      footer={<Btn kind="go" height={64} label={lines.length ? `Save ${lines.length} item${lines.length > 1 ? 's' : ''}` : 'Save'} disabled={!lines.length || busy} onPress={save} />}>
      <T color={colors.muted}>Pick what arrived. Type how many. If you know the cost, type the cost of one, or the total you paid.</T>
      <Row>
        <Btn flex kind="accent" height={60} label="Scan item" onPress={() => setScanning(true)} />
      </Row>
      <Field label="Search item" value={search} onChangeText={setSearch} placeholder="Type item name" selectTextOnFocus={false} />
      {found.map((i) => <Btn key={i.id} label={`Add ${i.name}`} onPress={() => add(i)} />)}
      {lines.map((l) => (
        <Card key={l.item.id}>
          <Row><T bold size={21} style={{ flex: 1 }}>{l.item.name}</T><T color={colors.muted}>Now {qtyText(l.item.stock)} {unitName(l.item)}</T></Row>
          <Field label={`How many ${unitName(l.item)} arrived`} value={l.qty} onChangeText={(v) => edit(l.item.id, { qty: v })} keyboardType="decimal-pad" />
          <Row>
            <View style={{ flex: 1 }}><Field label="Cost of one" value={l.each} onChangeText={(v) => edit(l.item.id, { each: v, total: '' })} keyboardType="decimal-pad" placeholder={moneyInput(l.item.cost)} /></View>
            <View style={{ flex: 1 }}><Field label="Or total paid" value={l.total} onChangeText={(v) => edit(l.item.id, { total: v, each: '' })} keyboardType="decimal-pad" /></View>
          </Row>
          <Btn label="Remove from this list" onPress={() => setLines((ls) => ls.filter((x) => x.item.id !== l.item.id))} />
        </Card>
      ))}
      {scanning ? (
        <Scanner onClose={() => setScanning(false)} onCode={async (code) => {
          setScanning(false);
          const f = await findByBarcode(db, code);
          if (f) add(f.item); else notify('Not found', `Barcode ${code} is not saved. Add the item in Items first.`);
        }} />
      ) : null}
    </Page>
  );
}

/** The low-stock items as a checklist: set how many to buy, share the list, tick items as they arrive. */
export function BuyListPage({ onClose, onRestock }: { onClose(): void; onRestock(rows: { item: Item; qty: number }[]): void }) {
  const db = useDb();
  const { colors } = useApp();
  const { notify } = useDialog();
  const [rows, setRows] = useState<{ item: Item; qty: string; got: boolean }[]>([]);
  useEffect(() => {
    (async () => {
      const low = await lowStock(db);
      const last = await lastBought(db);
      setRows(low.map((item) => ({ item, qty: qtyText(last.get(item.id) ?? Math.max(item.low_at * 2, 1000)), got: false })));
    })();
  }, [db]);
  const edit = (id: number, patch: Partial<{ qty: string; got: boolean }>) => setRows((rs) => rs.map((r) => (r.item.id === id ? { ...r, ...patch } : r)));
  const todo = rows.filter((r) => !r.got);
  const text = () => buyListText(todo.map((r) => ({ name: r.item.name, qty: r.qty, unit: unitName(r.item) })), fmtDate(Date.now()));
  const share = async () => { try { await Share.share({ message: text() }); } catch (e) { notify('Could not share', (e as Error).message); } };
  return (
    <Page title="Buy list" onClose={onClose}
      footer={rows.some((r) => r.got) ? <Btn kind="go" height={64} label="Add the ticked items to stock"
        onPress={() => onRestock(rows.filter((r) => r.got).map((r) => ({ item: r.item, qty: parseQty(r.qty) ?? 0 })).filter((x) => x.qty > 0))} /> : undefined}>
      {!rows.length ? <T color={colors.muted}>Nothing is low. Nothing to buy.</T> : <T color={colors.muted}>Tick an item when it arrives. Change the number to buy if you need.</T>}
      {rows.map((r) => (
        <Card key={r.item.id} tone={r.got ? 'quiet' : undefined}>
          <Row>
            <View style={{ flex: 1 }}>
              <T bold size={21} color={r.got ? colors.muted : undefined}>{r.item.name}</T>
              <T color={colors.muted}>{qtyText(r.item.stock)} {unitName(r.item)} left</T>
            </View>
            <Btn kind={r.got ? 'go' : 'plain'} label={r.got ? 'Arrived' : 'Not yet'} onPress={() => edit(r.item.id, { got: !r.got })} />
          </Row>
          <Field label={`Buy how many ${unitName(r.item)}`} value={r.qty} onChangeText={(v) => edit(r.item.id, { qty: v })} keyboardType="decimal-pad" />
        </Card>
      ))}
      {todo.length ? <Btn kind="accent" height={60} label="Share this list" onPress={share} /> : null}
      <Btn label="Show the list as text" onPress={() => notify('Buy list', text())} />
    </Page>
  );
}

/** Change many prices at once: choose items, choose the change, check the preview, apply. */
export function MassPricePage({ onClose }: { onClose(): void }) {
  const db = useDb();
  const { colors } = useApp();
  const { confirm, notify } = useDialog();
  const [items, setItems] = useState<Item[]>([]);
  const [search, setSearch] = useState('');
  const [mode, setMode] = useState<MassMode>('add');
  const [value, setValue] = useState('');
  const [ticked, setTicked] = useState<Set<number> | null>(null); // null = everything shown
  const [last, setLast] = useState<{ created_at: number } | null>(null);
  const refresh = useCallback(() => { lastMassPrice(db).then(setLast); }, [db]);
  useEffect(() => { searchItems(db, search).then(setItems); }, [db, search]);
  useEffect(refresh, [refresh]);

  const chosen = items.filter((i) => (ticked ? ticked.has(i.id) : true));
  const num = mode === 'pct' ? Number(value) * 100 : parseMoney(value.replace('-', ''));
  const sign = value.trim().startsWith('-') ? -1 : 1;
  const amount = num === null || Number.isNaN(num) ? null : mode === 'set' ? num : sign * num;
  const preview = amount === null || !value.trim() ? [] : previewMassPrice(chosen, mode, amount);
  const toggle = (id: number) => setTicked((t) => { const n = new Set(t ?? items.map((i) => i.id)); if (n.has(id)) n.delete(id); else n.add(id); return n; });

  const apply = async () => {
    if (!(await confirm('Change these prices?', `${preview.length} item${preview.length > 1 ? 's' : ''} will get a new price. You can undo this change afterwards.`, 'Change prices', 'Do not change'))) return;
    try { await applyMassPrice(db, preview, `${mode} ${value}`); setValue(''); refresh(); await notify('Done', 'The prices were changed.'); }
    catch (e) { notify('Not changed', (e as Error).message); }
  };
  const undo = async () => {
    if (!(await confirm('Undo the last price change?', 'The old prices come back. Items you changed again since then stay as they are.', 'Undo it', 'Keep'))) return;
    const r = await undoMassPrice(db);
    refresh();
    notify('Done', `${r.restored} price${r.restored === 1 ? '' : 's'} put back${r.skipped ? `, ${r.skipped} left alone` : ''}.`);
  };

  return (
    <Page title="Change prices" onClose={onClose}
      footer={<Btn kind="go" height={64} label={preview.length ? `Change ${preview.length} price${preview.length > 1 ? 's' : ''}` : 'Type the change first'} disabled={!preview.length} onPress={apply} />}>
      <T bold>1. Which items?</T>
      <Field label="Search (leave empty for all)" value={search} onChangeText={(v) => { setSearch(v); setTicked(null); }} selectTextOnFocus={false} />
      <T color={colors.muted}>{ticked ? `${chosen.length} ticked` : `All ${items.length} shown`}. Tap an item below to tick or untick it.</T>
      <T bold>2. What change?</T>
      <Seg options={[{ key: 'add', label: '+ / − pesos' }, { key: 'pct', label: '+ / − %' }, { key: 'set', label: 'One price' }]} value={mode} onChange={(m) => { setMode(m); setValue(''); }} />
      <Field label={mode === 'add' ? 'Pesos to add (use − to lower)' : mode === 'pct' ? 'Percent to add (use − to lower)' : 'New price for all'} value={value} onChangeText={setValue} keyboardType="numbers-and-punctuation" />
      <T bold>3. Check the new prices</T>
      {!preview.length ? <T color={colors.muted}>Nothing to show yet.</T> : null}
      <Table>
        <TableRow head cols={['Item', 'Old', 'New']} />
        {(preview.length ? preview : []).map((p, k) => <TableRow key={p.id} odd={k % 2 === 1} cols={[p.name, peso(p.old), peso(p.next)]} />)}
      </Table>
      <T size={15} color={colors.muted}>Pack and bulk prices are not changed. Percent changes round to the nearest 50 centavos.</T>
      <T bold>Items</T>
      {items.slice(0, 60).map((i) => (
        <Btn key={i.id} kind={(ticked ? ticked.has(i.id) : true) ? 'picked' : 'plain'} label={`${i.name}  ${peso(i.price)}`} onPress={() => toggle(i.id)} />
      ))}
      {last ? <Btn label={`Undo the last change (${fmtDate(last.created_at)})`} onPress={undo} /> : null}
    </Page>
  );
}

/** Items deleted in the last 30 days, with a Restore button. */
export function DeletedPage({ onClose }: { onClose(): void }) {
  const db = useDb();
  const { colors } = useApp();
  const [list, setList] = useState<Item[]>([]);
  const load = useCallback(() => { listDeleted(db).then(setList); }, [db]);
  useEffect(load, [load]);
  return (
    <Page title="Recently deleted" onClose={onClose}>
      <T color={colors.muted}>Deleted items stay here for 30 days. Restore brings back the item with its photo and stock.</T>
      {!list.length ? <T color={colors.muted}>Nothing deleted.</T> : null}
      {list.map((i) => (
        <Card key={i.id}>
          <T bold size={21}>{i.name}</T>
          <T color={colors.muted}>{peso(i.price)}, {qtyText(i.stock)} {unitName(i)} left. Deleted {fmtDate(i.deleted_at!)}</T>
          <Btn kind="go" label="Restore" onPress={async () => { await restoreItem(db, i.id); load(); }} />
        </Card>
      ))}
    </Page>
  );
}

/** Count the drawer at the end of the day and see if it matches what the app expects. */
export function CashCountPage({ onClose }: { onClose(): void }) {
  const db = useDb();
  const { colors } = useApp();
  const { notify } = useDialog();
  const [parts, setParts] = useState<CashParts | null>(null);
  const [start, setStart] = useState('');
  const [counted, setCounted] = useState('');
  const [saved, setSaved] = useState(false);
  useEffect(() => {
    (async () => {
      setParts(await cashParts(db));
      const l = await lastCashCount(db);
      if (l) setStart(moneyInput(l.counted));
    })();
  }, [db]);
  const s = parseMoney(start || '0');
  const c = counted.trim() ? parseMoney(counted) : null;
  const expected = parts && s !== null ? expectedCash(s, parts) : null;
  const diff = expected !== null && c !== null ? c - expected : null;
  const save = async () => {
    try { await saveCashCount(db, s!, c!, expected!); setSaved(true); } catch (e) { notify('Not saved', (e as Error).message); }
  };
  return (
    <Page title="Count the cash" onClose={onClose}
      footer={<Btn kind="go" height={64} label={saved ? 'Saved' : 'Save this count'} disabled={saved || diff === null} onPress={save} />}>
      <Field label="Cash you started the day with" value={start} onChangeText={(v) => { setStart(v); setSaved(false); }} keyboardType="decimal-pad" />
      {parts ? (
        <Table>
          <TableRow cols={['Cash sales today', peso(parts.cashSales)]} />
          <TableRow odd cols={['Utang payments received', peso(parts.payments)]} />
          <TableRow cols={['Load and GCash cash', peso(parts.loadCash)]} />
          <TableRow odd cols={['Expenses paid', '− ' + peso(parts.expenses)]} />
        </Table>
      ) : null}
      <Card><T>The drawer should have</T><T size={34} bold>{expected === null ? '-' : peso(expected)}</T></Card>
      <Field label="Cash you counted now" value={counted} onChangeText={(v) => { setCounted(v); setSaved(false); }} keyboardType="decimal-pad" />
      {diff !== null ? (
        <Card tone={diff === 0 ? 'good' : 'warn'}>
          <T size={26} bold color={diff === 0 ? colors.go : colors.warn}>{diff === 0 ? 'Exact. Nothing missing.' : diff > 0 ? `Over by ${peso(diff)}` : `Short by ${peso(-diff)}`}</T>
        </Card>
      ) : null}
      <T size={15} color={colors.muted}>Stock purchases paid from the drawer are not subtracted. Count them as an expense if you want them included.</T>
    </Page>
  );
}
