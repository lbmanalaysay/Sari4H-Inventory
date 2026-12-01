import { useSQLiteContext } from 'expo-sqlite';
import React, { useEffect, useRef, useState } from 'react';
import { FlatList, Pressable, View } from 'react-native';
import { useApp } from '../app-context';
import { CartLine, cartLineTotal, Db, findByBarcode, Item, recordSale, searchItems, stockUsed, unitPrice } from '../db';
import { lineTotal, moneyInput, parseMoney, parseQty, peso, qtyText } from '../format';
import { Btn, Field, Page, Photo, Row, T, useDialog } from '../ui';
import { ItemForm } from './ItemForm';
import { Scanner } from './Scanner';
import { ItemRow } from './ItemRow';

interface Editing { line: CartLine; index: number | null }

export function Sell({ cart, setCart }: { cart: CartLine[]; setCart: React.Dispatch<React.SetStateAction<CartLine[]>> }) {
  const db = useSQLiteContext() as unknown as Db;
  const { colors } = useApp();
  const { confirm, notify } = useDialog();
  const [search, setSearch] = useState('');
  const [results, setResults] = useState<Item[]>([]);
  const [scanning, setScanning] = useState(false);
  const [editing, setEditing] = useState<Editing | null>(null);
  const [paying, setPaying] = useState(false);
  const [newCode, setNewCode] = useState<string | null>(null);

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

  const total = cart.reduce((s, l) => s + cartLineTotal(l), 0);
  const short = (l: CartLine) =>
    cart.filter((x) => x.item.id === l.item.id).reduce((s, x) => s + stockUsed(x), 0) > l.item.stock;
  const searching = !!search.trim();

  return (
    <View style={{ flex: 1, padding: 16, gap: 10 }}>
      <Btn kind="accent" height={66} label="Scan barcode" onPress={() => setScanning(true)} />
      <Field label="Search item" value={search} onChangeText={setSearch} placeholder="Type item name" selectTextOnFocus={false} />
      {searching ? (
        <>
          <Btn label="Close search" onPress={() => setSearch('')} />
          <FlatList data={results} keyExtractor={(i) => String(i.id)} keyboardShouldPersistTaps="handled"
            contentContainerStyle={{ gap: 10 }} ListEmptyComponent={<T color={colors.muted}>No item found.</T>}
            renderItem={({ item }) => <ItemRow item={item} onPress={() => start(item)} />} />
        </>
      ) : (
        <FlatList data={cart} keyExtractor={(_, i) => String(i)} contentContainerStyle={{ gap: 10 }}
          ListEmptyComponent={<T color={colors.muted}>The cart is empty. Scan or search an item.</T>}
          renderItem={({ item: l, index }) => (
            <Pressable accessibilityRole="button" onPress={() => setEditing({ line: l, index })}
              style={{ flexDirection: 'row', gap: 12, alignItems: 'center', backgroundColor: colors.card, borderRadius: 14, padding: 10 }}>
              <Photo name={l.item.thumb} size={60} />
              <View style={{ flex: 1 }}>
                <T bold>{l.item.name}</T>
                <T color={colors.muted}>{qtyText(l.qty)} {l.pack ? 'pack' : l.item.unit === 'kg' ? 'kg' : 'pc'} × {peso(unitPrice(l))}</T>
                <T bold size={22}>{peso(cartLineTotal(l))}</T>
                {short(l) ? <T size={15} color={colors.warn}>More than the saved stock</T> : null}
              </View>
              <T size={15} color={colors.link}>Change</T>
            </Pressable>
          )} />
      )}
      {!searching && cart.length ? (
        <>
          <T size={22}>Total <T size={34} bold>{peso(total)}</T></T>
          <Row>
            <Btn label="Clear" onPress={async () => { if (await confirm('Clear cart?', 'All items in the cart will be removed.', 'Clear')) setCart([]); }} />
            <Btn flex kind="go" height={64} label="CASH" onPress={() => setPaying(true)} />
          </Row>
        </>
      ) : null}

      {scanning ? <Scanner onCode={scanned} onClose={() => setScanning(false)} /> : null}
      {newCode !== null ? (
        <ItemForm barcode={newCode} onClose={() => setNewCode(null)}
          onSaved={async (code) => { setNewCode(null); const f = code ? await findByBarcode(db, code) : null; if (f) start(f.item, f.pack); }} />
      ) : null}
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
            notify('Sale saved', `Change: ${peso(cash - total)}`);
          }} />
      ) : null}
    </View>
  );
}

function QtyPage({ editing, onDone, onRemove, onClose }: {
  editing: Editing; onDone(line: CartLine, scanNext: boolean): void; onRemove(): void; onClose(): void;
}) {
  const { colors } = useApp();
  const { item } = editing.line;
  const kg = item.unit === 'kg';
  const [pack, setPack] = useState(editing.line.pack);
  const [qty, setQty] = useState(qtyText(editing.line.qty));
  const [amount, setAmount] = useState(editing.line.amount === null ? '' : moneyInput(editing.line.amount));
  const price = unitPrice({ item, pack });
  const q = parseQty(qty);
  const a = amount ? parseMoney(amount) : null;
  const valid = !!q && q > 0 && (kg || q % 1000 === 0) && (!amount || !!a);

  const typeQty = (s: string) => { setQty(s); setAmount(''); };
  const typeAmount = (s: string) => {
    setAmount(s);
    const v = parseMoney(s);
    if (v && price) setQty(qtyText(Math.max(1, Math.round((v * 1000) / price))));
  };
  const step = (d: number) => typeQty(qtyText(Math.max(1000, (q ?? 0) + d)));
  const done = (scanNext: boolean) => onDone({ item, pack, qty: q!, amount: a }, scanNext);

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
      <T size={22}>{peso(price)}{kg ? ' per kg' : pack ? ` per pack of ${qtyText(item.pack_size! * 1000)}` : ' each'}</T>
      {item.pack_size ? (
        <Row>
          <Btn flex kind={pack ? 'plain' : 'picked'} label="Piece" onPress={() => setPack(false)} />
          <Btn flex kind={pack ? 'picked' : 'plain'} label="Pack" onPress={() => setPack(true)} />
        </Row>
      ) : null}
      {kg ? (
        <>
          <Row>{['0.25', '0.5', '1', '2'].map((v) => <Btn key={v} flex kind={qty === v && !amount ? 'picked' : 'plain'} label={`${v} kg`} onPress={() => typeQty(v)} />)}</Row>
          <Field label="Kilos" value={qty} onChangeText={typeQty} keyboardType="decimal-pad" />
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
      {!valid ? <T color={colors.warn}>{kg ? 'Type a weight or amount.' : 'Type a whole number.'}</T> : null}
    </Page>
  );
}

function Checkout({ total, onPay, onClose }: { total: number; onPay(cash: number): Promise<void>; onClose(): void }) {
  const { colors } = useApp();
  const { notify } = useDialog();
  const [cash, setCash] = useState('');
  const busy = useRef(false); // stops a double tap from saving the sale twice
  const paid = parseMoney(cash);
  const enough = paid !== null && paid >= total;
  const bills = [20, 50, 100, 200, 500, 1000].filter((b) => b * 100 >= total);
  const finish = async () => {
    if (busy.current || !enough) return;
    busy.current = true;
    try { await onPay(paid!); } catch (e) { busy.current = false; notify('Sale not saved', (e as Error).message); }
  };
  return (
    <Page title="Cash payment" onClose={onClose}
      footer={<Btn kind="go" height={70} disabled={!enough} label="Finish sale" onPress={finish} />}>
      <T>Total to pay</T>
      <T size={44} bold>{peso(total)}</T>
      <Btn label="Exact amount" onPress={() => setCash(moneyInput(total))} />
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10 }}>
        {bills.map((b) => <View key={b} style={{ minWidth: '30%', flexGrow: 1 }}><Btn height={64} kind={paid === b * 100 ? 'picked' : 'plain'} label={`₱${b}`} onPress={() => setCash(String(b))} /></View>)}
      </View>
      <Field label="Cash received" value={cash} onChangeText={setCash} keyboardType="decimal-pad" />
      <T>Change (sukli)</T>
      <T size={56} bold color={enough ? colors.go : colors.muted}>{enough ? peso(paid! - total) : '—'}</T>
    </Page>
  );
}
