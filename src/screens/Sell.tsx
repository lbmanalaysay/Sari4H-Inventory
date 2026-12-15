import React, { useEffect, useRef, useState } from 'react';
import { FlatList, Pressable, View } from 'react-native';
import { useApp, useDb } from '../app-context';
import { bulkApplies, CartLine, cartLineTotal, findByBarcode, getItem, gridItems, isMeasured, Item, recordSale, searchItems, stockUsed, unitPrice, unitWord, voidSale } from '../db';
import { holdSale, pendingCount } from '../pending';
import { report } from '../reports';
import { matchRank } from '../search';
import { lineTotal, moneyInput, parseMoney, parseQty, peso, periodRange, qtyText } from '../format';
import { getPerson, limitState, listPersons, PersonSummary, totalOwed } from '../utang';
import { Btn, Field, HelpButton, Page, Photo, Row, T, useDialog } from '../ui';
import { LoadPage } from './Load';
import { PersonPicker } from './PersonPicker';
import { ItemForm } from './ItemForm';
import { Scanner } from './Scanner';
import { Checkout } from './Checkout';
import { PendingPage } from './Pending';
import { ItemRow } from './ItemRow';

interface Editing { line: CartLine; index: number | null }

type Target = { id: number; name: string } | null;
type ListRow = { kind: 'cart'; line: CartLine; index: number } | { kind: 'item'; item: Item };

export function Sell({ cart, setCart, target, setTarget, onOpenSettings }: {
  cart: CartLine[]; setCart: React.Dispatch<React.SetStateAction<CartLine[]>>;
  target: Target; setTarget(t: Target): void; onOpenSettings(): void;
}) {
  const db = useDb();
  const { colors, settings } = useApp();
  const { confirm, notify } = useDialog();
  const [search, setSearch] = useState('');
  const [results, setResults] = useState<Item[]>([]);
  const [scanning, setScanning] = useState(false);
  const [editing, setEditing] = useState<Editing | null>(null);
  const [paying, setPaying] = useState(false);
  const [newCode, setNewCode] = useState<string | null>(null);
  const [picking, setPicking] = useState(false);
  const [quick, setQuick] = useState(false);
  const [loadOpen, setLoadOpen] = useState(false);
  const [hasSales, setHasSales] = useState(false);
  const [newName, setNewName] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);
  const [last, setLast] = useState<{ id: number; total: number } | null>(null); // the latest sale, for the Undo button
  const [tick, setTick] = useState(0);
  const [today, setToday] = useState<{ sales: number; profit: number; owed: number } | null>(null);
  const bump = () => setTick((t) => t + 1);
  useEffect(() => {
    let current = true;
    (async () => {
      const [from, to] = periodRange('day', Date.now());
      const r = await report(db, from, to);
      const owed = totalOwed(await listPersons(db));
      if (current) setToday({ sales: r.sales, profit: r.profit, owed });
    })().catch(() => {});
    return () => { current = false; };
  }, [db, tick]);
  useEffect(() => {
    if (!last) return;
    const t = setTimeout(() => setLast(null), 5 * 60000);
    return () => clearTimeout(t);
  }, [last]);
  const undoLast = async () => {
    if (!last) return;
    if (!(await confirm('Undo the last sale?', `The ${peso(last.total)} sale is cancelled and the items go back to your stock.`, 'Yes, undo the sale', 'Keep it'))) return;
    try { await voidSale(db, last.id); setLast(null); bump(); notify('Sale undone', 'The items are back in your stock.'); }
    catch (e) { notify('Could not undo', (e as Error).message); }
  };
  const [pendingOpen, setPendingOpen] = useState(false);
  const [holding, setHolding] = useState(false);
  const [pendingN, setPendingN] = useState(0);
  const refreshPending = React.useCallback(() => { pendingCount(db).then(setPendingN); }, [db]);
  useEffect(() => { refreshPending(); }, [refreshPending]);
  const busy = useRef(false); // stops a double tap from saving the same utang sale twice

  // Pick up price, name or stock changes made in the Items tab.
  useEffect(() => {
    searchItems(db, '').then((items) => {
      const byId = new Map(items.map((i) => [i.id, i]));
      setCart((old) => old.flatMap((l) => {
        const item = byId.get(l.item.id);
        if (!item || (l.pack && !item.pack_size) || item.unit !== l.item.unit) return [];
        return [{ ...l, item }];
      }));
    });
    db.getFirstAsync<{ n: number }>('SELECT COUNT(*) AS n FROM sales', []).then((r) => setHasSales(!!r?.n));
  }, [db, setCart]);

  useEffect(() => {
    let current = true;
    if (!search.trim()) setResults([]);
    else searchItems(db, search).then((r) => { if (current) setResults(r); });
    return () => { current = false; };
  }, [db, search]);

  const start = (item: Item, pack = false) =>
    setEditing({ index: null, line: { item, pack, qty: 1000, amount: null } });

  const scanned = async (code: string) => {
    setScanning(false);
    const found = await findByBarcode(db, code);
    if (found) return start(found.item, found.pack);
    if (await confirm('Item not found', `Barcode ${code} is not saved yet. Add it now?`, 'Add item')) setNewCode(code);
  };

  const put = (line: CartLine, index: number | null) => {
    setCart((old) => {
      if (index !== null) return old.map((l, i) => (i === index ? line : l));
      const same = old.findIndex((l) => l.item.id === line.item.id && l.pack === line.pack && l.amount === null && line.amount === null);
      if (same < 0) return [...old, line];
      return old.map((l, i) => (i === same ? { ...l, qty: l.qty + line.qty } : l));
    });
    setEditing(null);
    setSearch('');
  };

  const quickAdd = (item: Item) =>
    setCart((old) => {
      const i = old.findIndex((l) => l.item.id === item.id && !l.pack && l.amount === null);
      return i < 0 ? [...old, { item, pack: false, qty: 1000, amount: null }]
        : old.map((l, k) => (k === i ? { ...l, qty: l.qty + 1000 } : l));
    });

  const total = cart.reduce((s, l) => s + cartLineTotal(l), 0);
  const short = (l: CartLine) =>
    cart.filter((x) => x.item.id === l.item.id).reduce((s, x) => s + stockUsed(x), 0) > l.item.stock;
  const searching = !!search.trim();

  const charge = async (p: { id: number; name: string }) => {
    if (busy.current) return;
    busy.current = true;
    try {
      const person = await getPerson(db, p.id);
      if (!person) throw new Error('That person is not in the utang list any more.');
      if (limitState(person, total) === 'over' &&
        !(await confirm('Over the limit', `${person.name} would owe ${peso(person.balance + total)}, more than the ${peso(person.limit_amount!)} limit. Add anyway?`, 'Add anyway'))) {
        busy.current = false;
        return;
      }
      const saleId = await recordSale(db, cart, 0, Date.now(), person.id);
      setLast({ id: saleId, total }); bump();
      setCart([]);
      setTarget(null);
      setHasSales(true);
      busy.current = false;
      notify('Added to utang', `${person.name} now owes ${peso(person.balance + total)}.`);
    } catch (e) {
      busy.current = false;
      notify('Not saved', (e as Error).message);
    }
  };

  const rows: ListRow[] = searching
    ? results.map((item) => ({ kind: 'item', item }))
    : cart.map((line, index) => ({ kind: 'cart', line, index }));
  const needBackup = hasSales && (!settings.lastBackup || Date.now() - settings.lastBackup > 7 * 86400000);

  const busySelling = cart.length > 0 && !search.trim(); // while selling, only what is needed stays on screen
  const header = (
    <View style={{ gap: 10, paddingBottom: 10 }}>
      {today && !busySelling ? (
        <View accessibilityLabel="Today" style={{ flexDirection: 'row', justifyContent: 'space-between', gap: 8, backgroundColor: colors.card, borderRadius: 14, padding: 12 }}>
          <T size={15}>Today sales <T size={17} bold>{peso(today.sales)}</T></T>
          <T size={15}>Profit <T size={17} bold color={colors.go}>{peso(today.profit)}</T></T>
          <T size={15}>Utang <T size={17} bold color={today.owed ? colors.danger : colors.text}>{peso(today.owed)}</T></T>
          <HelpButton title="Selling" text="Scan an item or type its name, then tap CASH or UTANG. Tap Pictures to sell by tapping photos. Made a mistake? Tap Undo last sale for a few minutes after it." />
        </View>
      ) : null}
      {last && !busySelling ? <Btn kind="danger" label={`Undo last sale (${peso(last.total)})`} onPress={undoLast} /> : null}
      {needBackup && !busySelling ? (
        <Pressable accessibilityRole="button" onPress={onOpenSettings}
          style={{ borderWidth: 3, borderColor: colors.warn, borderRadius: 14, padding: 12 }}>
          <T bold color={colors.warn}>Time to back up. Tap here.</T>
        </Pressable>
      ) : null}
      {target ? (
        <View style={{ backgroundColor: colors.card, borderRadius: 14, padding: 12, gap: 8, borderWidth: 3, borderColor: colors.danger }}>
          <T bold>Adding items to the utang of {target.name}</T>
          <Btn label="Cancel this" onPress={() => setTarget(null)} />
        </View>
      ) : null}
      <Row>
        <View style={{ flex: 2 }}><Btn kind="accent" height={66} label="Scan barcode" onPress={() => setScanning(true)} /></View>
        <Btn flex height={66} label="Pictures" onPress={() => setQuick(true)} />
      </Row>
      <Field label="Search item" value={search} onChangeText={setSearch} placeholder="Type item name" selectTextOnFocus={false} />
      {searching ? <Btn label="Close search" onPress={() => setSearch('')} /> : null}
      {!busySelling ? (
        <Row>
          <Btn flex height={50} label="Price check" onPress={() => setChecking(true)} />
          <Btn flex height={50} label="Load, GCash" onPress={() => setLoadOpen(true)} />
          <Btn flex height={50} label={pendingN ? `Pending (${pendingN})` : 'Pending'} onPress={() => setPendingOpen(true)} />
        </Row>
      ) : null}
    </View>
  );

  return (
    <View style={{ flex: 1 }}>
      <FlatList<ListRow> data={rows} keyExtractor={(r, i) => (r.kind === 'item' ? 'i' + r.item.id : 'c' + i)}
        keyboardShouldPersistTaps="handled" contentContainerStyle={{ padding: 16, gap: 10 }} ListHeaderComponent={header}
        ListEmptyComponent={searching ? (
          <View style={{ gap: 10 }}>
            <T color={colors.muted}>No item found.</T>
            <Btn kind="accent" height={64} label="Add this item" onPress={() => setNewName(search.trim())} />
          </View>
        ) : <T color={colors.muted}>The cart is empty. Scan or search an item.</T>}
        renderItem={({ item: r }) => r.kind === 'item' ? <ItemRow item={r.item} onPress={() => start(r.item)} /> : (
          <Pressable accessibilityRole="button" onPress={() => setEditing({ line: r.line, index: r.index })}
            style={{ flexDirection: 'row', gap: 12, alignItems: 'center', backgroundColor: colors.card, borderRadius: 14, padding: 10 }}>
            <Photo name={r.line.item.thumb} size={60} />
            <View style={{ flex: 1 }}>
              <T bold>{r.line.item.name}</T>
              <T color={colors.muted}>{qtyText(r.line.qty)} {unitWord(r.line.item.unit, r.line.pack)} × {peso(unitPrice(r.line))}{bulkApplies(r.line) ? ' (bulk price)' : ''}</T>
              <T bold size={22}>{peso(cartLineTotal(r.line))}</T>
              {short(r.line) ? <T size={15} color={colors.warn}>More than the saved stock</T> : null}
            </View>
            {r.line.item.unit === 'pc' && !r.line.pack && r.line.amount === null ? (
              <View style={{ gap: 6 }}>
                <View style={{ width: 56 }}><Btn height={50} label="+" onPress={() => setCart((old) => old.map((l, i) => (i === r.index ? { ...l, qty: l.qty + 1000 } : l)))} /></View>
                <View style={{ width: 56 }}><Btn height={50} label="−" onPress={() => setCart((old) => (r.line.qty <= 1000 ? old.filter((_, i) => i !== r.index) : old.map((l, i) => (i === r.index ? { ...l, qty: l.qty - 1000 } : l))))} /></View>
              </View>
            ) : <T size={15} color={colors.link}>Change</T>}
          </Pressable>
        )} />
      {!searching && cart.length ? (
        <View style={{ padding: 16, gap: 10, backgroundColor: colors.bg }}>
          <Row>
            <Btn flex height={48} label="Take out last" onPress={() => setCart((old) => old.slice(0, -1))} />
            <Btn flex height={48} label="Clear" onPress={async () => { if (await confirm('Clear cart?', 'All items in the cart will be removed.', 'Yes, clear', 'Keep it')) setCart([]); }} />
            {!target ? <Btn flex height={48} label="Pending" onPress={() => setHolding(true)} /> : null}
          </Row>
          <T size={22}>Total <T size={34} bold>{peso(total)}</T></T>
          <Row>
            <Btn flex kind="go" height={68} label="CASH" onPress={() => setPaying(true)} />
            <Btn flex kind="danger" height={68} label={target ? 'ADD UTANG' : 'UTANG'} onPress={() => (target ? charge(target) : setPicking(true))} />
          </Row>
        </View>
      ) : null}

      {scanning ? <Scanner onCode={scanned} onClose={() => setScanning(false)} /> : null}
      {newCode !== null ? (
        <ItemForm barcode={newCode} onClose={() => setNewCode(null)}
          onSaved={async (code) => { setNewCode(null); const f = code ? await findByBarcode(db, code) : null; if (f) start(f.item, f.pack); }} />
      ) : null}
      {newName !== null ? (
        <ItemForm name={newName} onClose={() => setNewName(null)}
          onSaved={async (_code, id) => { setNewName(null); const it = await getItem(db, id); if (it) start(it); }} />
      ) : null}
      {pendingOpen ? <PendingPage onClose={() => setPendingOpen(false)} onChanged={refreshPending} /> : null}
      {holding ? (
        <HoldPage total={total} hold={settings.holdPending} onClose={() => setHolding(false)}
          onSave={async (note) => {
            await holdSale(db, cart, note, settings.holdPending);
            setCart([]); setHolding(false); setSearch('');
            refreshPending();
            notify('Saved as pending', settings.holdPending ? 'The items are set aside. Open Pending orders when the customer pays.' : 'Open Pending orders when the customer pays.');
          }} />
      ) : null}
      {checking ? <PriceCheck onClose={() => setChecking(false)} /> : null}
      {quick ? <QuickPage cart={cart} onAdd={quickAdd} onWeigh={start} onClose={() => setQuick(false)} /> : null}
      {editing ? (
        <QtyPage editing={editing} onClose={() => setEditing(null)}
          onDone={(line, scanNext) => { put(line, editing.index); if (scanNext) setScanning(true); }}
          onRemove={() => { setCart((old) => old.filter((_, i) => i !== editing.index)); setEditing(null); }} />
      ) : null}
      {paying ? (
        <Checkout total={total} onClose={() => setPaying(false)}
          onPay={async (cash) => {
            const saleId = await recordSale(db, cart, cash);
            setLast({ id: saleId, total }); bump();
            setCart([]);
            setPaying(false);
            setHasSales(true);
            notify('Sale saved', `Change: ${peso(cash - total)}`);
          }} />
      ) : null}
      {picking ? <PersonPicker onClose={() => setPicking(false)} onPick={(p: PersonSummary) => { setPicking(false); charge(p); }} /> : null}
      {loadOpen ? <LoadPage onClose={() => { setLoadOpen(false); refreshPending(); }} /> : null}
    </View>
  );
}

/** Big picture buttons: pinned items first, then best sellers, then the rest. */
function QuickPage({ cart, onAdd, onWeigh, onClose }: {
  cart: CartLine[]; onAdd(item: Item): void; onWeigh(item: Item): void; onClose(): void;
}) {
  const db = useDb();
  const { colors, feedback } = useApp();
  const [all, setAll] = useState<Item[] | null>(null);
  const [q, setQ] = useState('');
  useEffect(() => { gridItems(db).then(setAll); }, [db]);
  const items = all && (q.trim() ? all.filter((i) => matchRank(q, i.name) !== null) : all);
  const inCart = (i: Item) => cart.filter((l) => l.item.id === i.id && !l.pack).reduce((s, l) => s + l.qty, 0);
  return (
    <Page title="Pictures" onClose={onClose} footer={<Btn kind="go" height={64} label={`Done (${cart.length} in cart)`} onPress={onClose} />}>
      <Field label="Search" value={q} onChangeText={setQ} placeholder="Type item name" selectTextOnFocus={false} />
      {items && !items.length ? <T color={colors.muted}>{all?.length ? 'No item found.' : 'No items yet. Add items in the Items tab.'}</T> : null}
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 12 }}>
        {(items ?? []).map((i) => {
          const n = inCart(i);
          return (
            <Pressable key={i.id} accessibilityRole="button" accessibilityLabel={`${i.name}, ${peso(i.price)}`}
              onPress={() => { if (isMeasured(i.unit)) onWeigh(i); else { feedback(); onAdd(i); } }}
              style={({ pressed }) => ({ width: '47%', flexGrow: 1, backgroundColor: colors.card, borderRadius: 14, padding: 10, alignItems: 'center', gap: 4,
                borderWidth: n ? 3 : 0, borderColor: colors.accent, opacity: pressed ? 0.7 : 1 })}>
              <Photo name={i.thumb} size={110} />
              <T bold size={19} numberOfLines={2} style={{ textAlign: 'center' }}>{i.name}</T>
              <T size={22} bold>{peso(i.price)}{i.unit === 'pc' ? '' : ` / ${i.unit}`}</T>
              {n ? <T bold color={colors.accent}>In cart: {qtyText(n)}</T> : <T color={colors.muted}>{isMeasured(i.unit) ? 'Tap to measure' : 'Tap to add'}</T>}
            </Pressable>
          );
        })}
      </View>
    </Page>
  );
}

function QtyPage({ editing, onDone, onRemove, onClose }: {
  editing: Editing; onDone(line: CartLine, scanNext: boolean): void; onRemove(): void; onClose(): void;
}) {
  const { colors } = useApp();
  const { item } = editing.line;
  const kg = isMeasured(item.unit);
  const [pack, setPack] = useState(editing.line.pack);
  const [qty, setQty] = useState(qtyText(editing.line.qty));
  const [amount, setAmount] = useState(editing.line.amount === null ? '' : moneyInput(editing.line.amount));
  const [custom, setCustom] = useState(editing.line.price == null ? '' : moneyInput(editing.line.price));
  const cv = custom.trim() ? parseMoney(custom) : null;
  const price = unitPrice({ item, pack, price: cv, qty: parseQty(qty) ?? 0 });
  const q = parseQty(qty);
  const a = amount ? parseMoney(amount) : null;
  const valid = !!q && q > 0 && (kg || q % 1000 === 0) && (!amount || !!a) && (!custom.trim() || (!!cv && cv > 0));

  const typeQty = (s: string) => { setQty(s); setAmount(''); };
  const typeAmount = (s: string) => {
    setAmount(s);
    const v = parseMoney(s);
    if (v && price) setQty(qtyText(Math.max(1, Math.round((v * 1000) / price))));
  };
  const step = (d: number) => typeQty(qtyText(Math.max(1000, (q ?? 0) + d)));
  const done = (scanNext: boolean) => onDone({ item, pack, qty: q!, amount: a, price: cv }, scanNext);

  return (
    <Page title={item.name} onClose={onClose}
      footer={<>
        <T size={22}>Subtotal <T size={30} bold>{peso(valid ? a ?? lineTotal(price, q!) : 0)}</T></T>
        <Btn kind="go" height={64} disabled={!valid} label={editing.index === null ? 'Add to cart' : 'Save change'} onPress={() => done(false)} />
        {editing.index === null
          ? <Btn disabled={!valid} label="Add and scan next" onPress={() => done(true)} />
          : <Btn kind="danger" label="Remove from cart" onPress={onRemove} />}
      </>}>
      <View style={{ alignItems: 'center' }}><Photo name={item.photo} size={180} /></View>
      <T size={22}>{peso(price)}{kg ? ` per ${item.unit}` : pack ? ` per pack of ${qtyText(item.pack_size! * 1000)}` : ' each'}</T>
      {item.pack_size ? (
        <Row>
          <Btn flex kind={pack ? 'plain' : 'picked'} label="Piece" onPress={() => { setPack(false); setCustom(''); }} />
          <Btn flex kind={pack ? 'picked' : 'plain'} label="Pack" onPress={() => { setPack(true); setCustom(''); }} />
        </Row>
      ) : null}
      {kg ? (
        <>
          <Row>{(item.unit === 'L'
            ? [['0.05', '50 ml'], ['0.1', '100 ml'], ['0.25', '250 ml'], ['0.5', '500 ml'], ['1', '1 L']]
            : [['0.25', '0.25 kg'], ['0.5', '0.5 kg'], ['1', '1 kg'], ['2', '2 kg']]
          ).map(([v, label]) => <Btn key={v} flex kind={qty === v && !amount ? 'picked' : 'plain'} label={label} onPress={() => typeQty(v)} />)}</Row>
          <Field label={item.unit === 'L' ? 'Liters (0.25 = 250 ml)' : 'Kilos'} value={qty} onChangeText={typeQty} keyboardType="decimal-pad" />
          <Field label="Or amount in pesos" value={amount} onChangeText={typeAmount} keyboardType="decimal-pad" placeholder="Example: 20" />
        </>
      ) : (
        <>
          <Row>
            <Btn flex label="−" height={64} onPress={() => step(-1000)} />
            <View style={{ flex: 1 }}><Field label="Quantity" value={qty} onChangeText={typeQty} keyboardType="number-pad" /></View>
            <Btn flex label="+" height={64} onPress={() => step(1000)} />
          </Row>
          <Row>{[5, 10, 20].map((n) => <Btn key={n} flex label={`+${n}`} onPress={() => step(n * 1000)} />)}</Row>
        </>
      )}
      <Field label="Price for this sale only (optional)" value={custom} onChangeText={(t) => { setCustom(t); setAmount(''); }} keyboardType="decimal-pad"
        placeholder={`Saved price: ${peso(unitPrice({ item, pack }))}`} />
      {!pack && !custom.trim() && bulkApplies({ item, pack, qty: q ?? 0 }) ? <T bold color={colors.go}>Bulk price applied</T> : null}
      {custom.trim() ? <T color={colors.muted}>The saved price of the item does not change.</T> : null}
      {!valid ? <T color={colors.warn}>{kg ? 'Type a weight or amount.' : 'Type a whole number.'}</T> : null}
    </Page>
  );
}

function HoldPage({ total, hold, onSave, onClose }: { total: number; hold: boolean; onSave(note: string): Promise<void>; onClose(): void }) {
  const { notify } = useDialog();
  const [note, setNote] = useState('');
  const busy = useRef(false);
  const save = async () => {
    if (busy.current) return;
    busy.current = true;
    try { await onSave(note); } catch (e) { busy.current = false; notify('Not saved', (e as Error).message); }
  };
  return (
    <Page title="Set aside as pending" onClose={onClose} footer={<Btn kind="go" height={64} label="Save as pending" onPress={save} />}>
      <T>Total</T>
      <T size={40} bold>{peso(total)}</T>
      <Field label="Name or note (optional)" value={note} onChangeText={setNote} selectTextOnFocus={false} placeholder="Example: Aling Rosa, promo load" />
      <T>{hold ? 'The items are taken off your stock now, so they cannot be sold twice. If you cancel the order they come back.' : 'The items stay in your stock until the customer pays.'}</T>
    </Page>
  );
}

/** Scan to see the price, stock and photo, without selling anything. */
function PriceCheck({ onClose }: { onClose(): void }) {
  const db = useDb();
  const { colors } = useApp();
  const [scanning, setScanning] = useState(true);
  const [found, setFound] = useState<{ item: Item; pack: boolean } | null | undefined>(undefined);
  const [code, setCode] = useState('');
  const onCode = async (c: string) => { setCode(c); setScanning(false); setFound((await findByBarcode(db, c)) ?? null); };
  return (
    <Page title="Price check" onClose={onClose}
      footer={<><Btn kind="accent" height={64} label="Scan another" onPress={() => { setFound(undefined); setScanning(true); }} /><Btn height={56} label="Done" onPress={onClose} /></>}>
      {found ? (
        <View style={{ alignItems: 'center', gap: 8 }}>
          <Photo name={found.item.photo} size={200} />
          <T size={28} bold style={{ textAlign: 'center' }}>{found.item.name}</T>
          <T size={48} bold color={colors.go}>{peso(unitPrice({ item: found.item, pack: found.pack, qty: 1000 }))}</T>
          <T color={colors.muted}>{found.pack ? 'Price of the pack' : found.item.unit === 'pc' ? 'Each' : `Per ${found.item.unit}`}</T>
          {found.item.bulk_qty && found.item.bulk_price ? <T>From {qtyText(found.item.bulk_qty)}: {peso(found.item.bulk_price)} each</T> : null}
          <T>{qtyText(found.item.stock)} {unitWord(found.item.unit, false, true)} in stock</T>
        </View>
      ) : found === null ? <T size={22} bold color={colors.warn}>Not saved yet: {code}</T> : <T color={colors.muted}>Point the camera at a barcode.</T>}
      {scanning ? <Scanner onCode={onCode} onClose={() => { setScanning(false); if (found === undefined) onClose(); }} /> : null}
    </Page>
  );
}
