import React, { useEffect, useRef, useState } from 'react';
import { FlatList, Pressable, View } from 'react-native';
import { useApp, useDb } from '../app-context';
import { bulkApplies, CartLine, cartLineTotal, findByBarcode, getItem, isMeasured, Item, quickItems, recordSale, searchItems, stockUsed, unitPrice, unitWord } from '../db';
import { holdSale, pendingCount } from '../pending';
import { lineTotal, moneyInput, parseMoney, parseQty, peso, qtyText } from '../format';
import { getPerson, limitState, PersonSummary } from '../utang';
import { Btn, Field, Page, Photo, Row, T, useDialog } from '../ui';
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
      await recordSale(db, cart, 0, Date.now(), person.id);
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

  const header = (
    <View style={{ gap: 10, paddingBottom: 10 }}>
      {needBackup ? (
        <Pressable accessibilityRole="button" onPress={onOpenSettings}
          style={{ borderWidth: 3, borderColor: colors.warn, borderRadius: 14, padding: 12 }}>
          <T bold color={colors.warn}>Back up your records. Tap here, then choose Back up now in Settings.</T>
        </Pressable>
      ) : null}
      {target ? (
        <View style={{ backgroundColor: colors.card, borderRadius: 14, padding: 12, gap: 8, borderWidth: 3, borderColor: colors.danger }}>
          <T bold>Adding items to the utang of {target.name}</T>
          <Btn label="Cancel this" onPress={() => setTarget(null)} />
        </View>
      ) : null}
      <Btn kind="accent" height={66} label="Scan barcode" onPress={() => setScanning(true)} />
      <Row>
        <Btn flex label="Quick items" onPress={() => setQuick(true)} />
        <Btn flex label="Load and GCash" onPress={() => setLoadOpen(true)} />
      </Row>
      <Btn label={pendingN ? `Pending orders (${pendingN})` : 'Pending orders'} onPress={() => setPendingOpen(true)} />
      <Field label="Search item" value={search} onChangeText={setSearch} placeholder="Type item name" selectTextOnFocus={false} />
      {searching ? <Btn label="Close search" onPress={() => setSearch('')} /> : null}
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
            <T size={15} color={colors.link}>Change</T>
          </Pressable>
        )} />
      {!searching && cart.length ? (
        <View style={{ padding: 16, gap: 10, backgroundColor: colors.bg }}>
          <T size={22}>Total <T size={34} bold>{peso(total)}</T></T>
          <Row>
            <Btn label="Clear" onPress={async () => { if (await confirm('Clear cart?', 'All items in the cart will be removed.', 'Clear')) setCart([]); }} />
            <Btn flex kind="go" height={64} label="CASH" onPress={() => setPaying(true)} />
            <Btn flex kind="danger" height={64} label={target ? 'ADD UTANG' : 'UTANG'} onPress={() => (target ? charge(target) : setPicking(true))} />
          </Row>
          {!target ? <Btn label="PENDING (not paid yet)" onPress={() => setHolding(true)} /> : null}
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
      {quick ? <QuickPage cart={cart} onAdd={quickAdd} onWeigh={start} onClose={() => setQuick(false)} /> : null}
      {editing ? (
        <QtyPage editing={editing} onClose={() => setEditing(null)}
          onDone={(line, scanNext) => { put(line, editing.index); if (scanNext) setScanning(true); }}
          onRemove={() => { setCart((old) => old.filter((_, i) => i !== editing.index)); setEditing(null); }} />
      ) : null}
      {paying ? (
        <Checkout total={total} onClose={() => setPaying(false)}
          onPay={async (cash) => {
            await recordSale(db, cart, cash);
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

/** Big picture buttons for the items marked as quick items. */
function QuickPage({ cart, onAdd, onWeigh, onClose }: {
  cart: CartLine[]; onAdd(item: Item): void; onWeigh(item: Item): void; onClose(): void;
}) {
  const db = useDb();
  const { colors, feedback } = useApp();
  const [items, setItems] = useState<Item[] | null>(null);
  useEffect(() => { quickItems(db).then(setItems); }, [db]);
  const inCart = (i: Item) => cart.filter((l) => l.item.id === i.id && !l.pack).reduce((s, l) => s + l.qty, 0);
  return (
    <Page title="Quick items" onClose={onClose} footer={<Btn kind="go" height={64} label={`Done (${cart.length} in cart)`} onPress={onClose} />}>
      {items && !items.length ? (
        <T color={colors.muted}>No quick items yet. In Items, open an item and turn on "Quick button on Sell screen".</T>
      ) : null}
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
