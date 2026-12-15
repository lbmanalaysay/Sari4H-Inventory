import { useSQLiteContext } from 'expo-sqlite';
import React, { useEffect, useRef, useState } from 'react';
import { View } from 'react-native';
import { useApp } from '../app-context';
import { Db, Item, priceHistory, removeItem, saveItem, stockHistory, undoStockChange, Unit } from '../db';
import { addMonthsIso, fmtDate, moneyInput, peso, parseMoney, parseQty, qtyText, validIsoDate } from '../format';
import { usePin } from '../pin-ui';
import { deletePhotos } from '../photos';
import { usePhotoTaker } from './PhotoTaker';
import { Btn, Field, Page, Photo, Row, T, useDialog } from '../ui';
import { Scanner } from './Scanner';

export function ItemForm({ item, barcode, name, onClose, onSaved }: {
  item?: Item; barcode?: string; name?: string; onClose(): void; onSaved(barcode: string | null, id: number): void;
}) {
  const db = useSQLiteContext() as unknown as Db;
  const { colors } = useApp();
  const { confirm, notify } = useDialog();
  const { requirePin } = usePin();
  const initial = {
    name: item?.name ?? name ?? '',
    barcode: item?.barcode ?? barcode ?? '',
    unit: (item?.unit ?? 'pc') as Unit,
    price: item ? moneyInput(item.price) : '',
    cost: item?.cost ? moneyInput(item.cost) : '',
    stock: item ? qtyText(item.stock) : '0',
    lowAt: item ? qtyText(item.low_at) : '5',
    packSize: item?.pack_size ? String(item.pack_size) : '',
    packPrice: item?.pack_price ? moneyInput(item.pack_price) : '',
    packBarcode: item?.pack_barcode ?? '',
    expiry: item?.expiry ?? '',
    bulkQty: item?.bulk_qty ? qtyText(item.bulk_qty) : '',
    bulkPrice: item?.bulk_price ? moneyInput(item.bulk_price) : '',
  };
  const [f, setF] = useState(initial);
  const [photo, setPhoto] = useState({ photo: item?.photo ?? null, thumb: item?.thumb ?? null });
  const [hasPack, setHasPack] = useState(!!item?.pack_size);
  const [fav, setFav] = useState(!!item?.fav);
  const [scanFor, setScanFor] = useState<'barcode' | 'packBarcode' | null>(null);
  const photoTaker = usePhotoTaker();
  const made = useRef<string[]>([]); // photo files created while this form is open
  const busy = useRef(false);
  const [history, setHistory] = useState<Awaited<ReturnType<typeof priceHistory>>>([]);
  const [stockLog, setStockLog] = useState<Awaited<ReturnType<typeof stockHistory>>>([]);
  const [reload, setReload] = useState(0);
  useEffect(() => { if (item) priceHistory(db, item.id).then(setHistory).catch(() => {}); }, [db, item]);
  useEffect(() => { if (item) stockHistory(db, item.id).then(setStockLog).catch(() => {}); }, [db, item, reload]);
  const lastStock = stockLog.find((c) => !c.undone);
  const undoStock = async () => {
    if (!item || !lastStock) return;
    if (!(await confirm('Undo this stock change?', `${lastStock.delta > 0 ? 'Takes off' : 'Puts back'} ${qtyText(Math.abs(lastStock.delta))}.`, 'Undo'))) return;
    await undoStockChange(db, item.id);
    const fresh = await db.getFirstAsync<{ stock: number }>('SELECT stock FROM items WHERE id = ?', [item.id]);
    if (fresh) setF((o) => ({ ...o, stock: qtyText(fresh.stock) }));
    setReload((n) => n + 1);
  };
  const set = (key: keyof typeof initial) => (value: string) => setF((old) => ({ ...old, [key]: value }));

  const takePhoto = async (source: 'camera' | 'gallery') => {
    try {
      const p = await photoTaker.take(source);
      if (!p) return;
      made.current.push(p.photo);
      if (p.thumb) made.current.push(p.thumb);
      setPhoto(p);
    } catch (e) {
      notify('Photo not added', (e as Error).message);
    }
  };

  const close = async () => {
    const dirty = JSON.stringify(f) !== JSON.stringify(initial) || photo.photo !== (item?.photo ?? null) || fav !== !!item?.fav;
    if (dirty && !(await confirm('Leave without saving?', 'Your changes will be lost.', 'Leave'))) return;
    deletePhotos(...made.current);
    onClose();
  };

  const addStock = (n: number) => {
    const negative = f.stock.startsWith('-');
    const now = (parseQty(f.stock.replace('-', '')) ?? 0) * (negative ? -1 : 1);
    set('stock')(qtyText(now + n * 1000));
  };

  const save = async () => {
    if (busy.current) return;
    busy.current = true;
    try {
      const need = (v: number | null, what: string) => { if (v === null) throw new Error(`Please check the ${what}.`); return v; };
      const price = need(parseMoney(f.price), 'selling price');
      if (!price) throw new Error('The selling price must be more than zero.');
      const pack = hasPack && f.unit === 'pc';
      const packSize = pack ? Number(f.packSize) : null;
      if (pack && (!Number.isInteger(packSize) || packSize! < 2)) throw new Error('Pieces in one pack must be 2 or more.');
      const packPrice = pack ? need(parseMoney(f.packPrice), 'pack price') : null;
      if (pack && !packPrice) throw new Error('The pack price must be more than zero.');
      if (f.expiry.trim() && !validIsoDate(f.expiry.trim())) throw new Error('The expiry date must look like 2026-12-31 (year-month-day).');
      const newCost = f.cost ? need(parseMoney(f.cost), 'cost price') : 0;
      if (item && (item.price !== price || item.cost !== newCost)) {
        const ok = await confirm('Price changed',
          `Selling price: ${peso(item.price)} to ${peso(price)}.${item.cost !== newCost ? `\nCost: ${peso(item.cost)} to ${peso(newCost)}.` : ''}\nNew sales use the new price. Past sales keep the old price.`, 'Yes, change it');
        if (!ok) { busy.current = false; return; }
      }
      const bulkQty = f.bulkQty.trim() ? need(parseQty(f.bulkQty.trim()), 'bulk quantity') : null;
      const bulkPrice = f.bulkPrice.trim() ? need(parseMoney(f.bulkPrice), 'bulk price') : null;
      const sign = f.stock.trim().startsWith('-') ? -1 : 1;
      const savedId = await saveItem(db, {
        name: f.name, barcode: f.barcode || null, unit: f.unit, price,
        cost: f.cost ? need(parseMoney(f.cost), 'cost price') : 0,
        stock: sign * need(parseQty(f.stock.trim().replace(/^-/, '') || '0'), 'stock'),
        low_at: need(parseQty(f.lowAt || '0'), 'low stock level'),
        pack_size: packSize, pack_price: packPrice, pack_barcode: pack ? f.packBarcode || null : null,
        expiry: f.expiry.trim() || null, fav: fav ? 1 : 0, bulk_qty: bulkQty, bulk_price: bulkPrice,
        ...photo,
      }, item?.id);
      // Remove photo files that are no longer used.
      deletePhotos(...[...made.current, item?.photo ?? null, item?.thumb ?? null]
        .filter((n) => n !== photo.photo && n !== photo.thumb));
      onSaved(f.barcode || null, savedId);
    } catch (e) {
      busy.current = false;
      notify('Not saved', (e as Error).message);
    }
  };

  const remove = async () => {
    if (!(await requirePin())) return;
    if (!(await confirm('Delete this item?', `"${item!.name}" will be removed from your list. Past sales are kept, and you can bring it back from Recently deleted for 30 days.`, 'Delete'))) return;
    await removeItem(db, item!.id);
    deletePhotos(...made.current);
    onClose();
  };

  return (
    <Page title={item ? 'Edit item' : 'Add item'} onClose={close}
      footer={<Btn kind="go" height={64} label="Save item" onPress={save} />}>
      <View style={{ alignItems: 'center' }}><Photo name={photo.photo} size={170} /></View>
      <Row>
        <Btn flex label="Take photo" onPress={() => takePhoto('camera')} />
        <Btn flex label="From gallery" onPress={() => takePhoto('gallery')} />
      </Row>
      {photo.photo ? <Btn label="Remove photo" onPress={() => setPhoto({ photo: null, thumb: null })} /> : null}
      <Field label="Name" value={f.name} onChangeText={set('name')} selectTextOnFocus={false} />
      <Field label="Barcode (optional)" value={f.barcode} onChangeText={set('barcode')} autoCapitalize="none" />
      <Btn label="Scan barcode" onPress={() => setScanFor('barcode')} />
      <T>Sold by</T>
      <Row>
        <Btn flex kind={f.unit === 'pc' ? 'picked' : 'plain'} label="Piece / tingi" onPress={() => set('unit')('pc')} />
        <Btn flex kind={f.unit === 'kg' ? 'picked' : 'plain'} label="Weight (kg)" onPress={() => set('unit')('kg')} />
        <Btn flex kind={f.unit === 'L' ? 'picked' : 'plain'} label="Liquid (L)" onPress={() => set('unit')('L')} />
      </Row>
      <Field label={f.unit === 'kg' ? 'Selling price per kg' : f.unit === 'L' ? 'Selling price per liter' : 'Selling price per piece'} value={f.price} onChangeText={set('price')} keyboardType="decimal-pad" />
      <Field label={f.unit === 'kg' ? 'Cost price per kg (optional)' : f.unit === 'L' ? 'Cost price per liter (optional)' : 'Cost price per piece (optional)'} value={f.cost} onChangeText={set('cost')} keyboardType="decimal-pad" />
      <Field label={f.unit === 'kg' ? 'Stock (kg)' : f.unit === 'L' ? 'Stock (liters, 0.5 = half a liter)' : 'Stock (pieces)'} value={f.stock} onChangeText={set('stock')} keyboardType="decimal-pad" />
      <Row>{[-1, 1, 10].map((n) => <Btn key={n} flex label={n > 0 ? `+${n}` : '−1'} onPress={() => addStock(n)} />)}</Row>
      {hasPack && f.unit === 'pc' && Number(f.packSize) > 1
        ? <Btn label={`Add 1 pack (+${Number(f.packSize)} pieces)`} onPress={() => addStock(Number(f.packSize))} /> : null}
      <Field label="Warn me when stock is at or below" value={f.lowAt} onChangeText={set('lowAt')} keyboardType="decimal-pad" />
      {f.unit === 'pc' ? (
        <>
          <Btn kind={hasPack ? 'picked' : 'plain'} label={hasPack ? 'Also sold by pack: Yes' : 'Also sold by pack: No'} onPress={() => setHasPack(!hasPack)} />
          {hasPack ? (
            <>
              <Field label="Pieces in one pack" value={f.packSize} onChangeText={set('packSize')} keyboardType="number-pad" />
              <Field label="Selling price per pack" value={f.packPrice} onChangeText={set('packPrice')} keyboardType="decimal-pad" />
              <Field label="Pack barcode (optional)" value={f.packBarcode} onChangeText={set('packBarcode')} autoCapitalize="none" />
              <Btn label="Scan pack barcode" onPress={() => setScanFor('packBarcode')} />
            </>
          ) : null}
        </>
      ) : null}
      <T bold>Bulk price (optional)</T>
      <Field label={f.unit === 'pc' ? 'Bulk price starts at (pieces)' : `Bulk price starts at (${f.unit === 'kg' ? 'kg' : 'liters'})`} value={f.bulkQty} onChangeText={set('bulkQty')} keyboardType="decimal-pad" placeholder="Example: 12" />
      <Field label={f.unit === 'pc' ? 'Price of each piece at bulk' : `Price per ${f.unit === 'kg' ? 'kg' : 'liter'} at bulk`} value={f.bulkPrice} onChangeText={set('bulkPrice')} keyboardType="decimal-pad" />
      {f.bulkQty || f.bulkPrice ? <Btn label="No bulk price" onPress={() => setF((o) => ({ ...o, bulkQty: '', bulkPrice: '' }))} /> : null}
      <Field label="Expiry date (optional)" value={f.expiry} onChangeText={set('expiry')} placeholder="2026-12-31" keyboardType="numbers-and-punctuation" />
      <Row>
        {[['+3 months', 3], ['+6 months', 6], ['+1 year', 12]].map(([label, m]) => (
          <Btn key={label as string} flex label={label as string} onPress={() => set('expiry')(addMonthsIso(Date.now(), m as number))} />
        ))}
      </Row>
      {f.expiry ? <Btn label="No expiry date" onPress={() => set('expiry')('')} /> : null}
      <Btn kind={fav ? 'picked' : 'plain'} label={fav ? 'Quick button on Sell screen: Yes' : 'Quick button on Sell screen: No'} onPress={() => setFav(!fav)} />
      {item ? <Btn kind="danger" label="Delete item" onPress={remove} /> : null}
      {stockLog.length ? (
        <View style={{ gap: 4 }}>
          <T bold>Stock changes</T>
          {stockLog.map((c) => <T key={c.id} color={colors.muted} style={{ textDecorationLine: c.undone ? 'line-through' : 'none' }}>{fmtDate(c.changed_at)}: {c.delta > 0 ? '+' : '-'}{qtyText(Math.abs(c.delta))}, now {qtyText(c.after)}{c.undone ? ' (undone)' : ''}</T>)}
          {lastStock ? <Btn label={`Undo last stock change (${lastStock.delta > 0 ? '+' : '-'}${qtyText(Math.abs(lastStock.delta))})`} onPress={undoStock} /> : null}
        </View>
      ) : null}
      {history.length ? (
        <View style={{ gap: 4 }}>
          <T bold>Price changes</T>
          {history.map((h, i) => <T key={i} color={colors.muted}>{fmtDate(h.changed_at)}: {peso(h.old_price)} to {peso(h.new_price)}</T>)}
        </View>
      ) : null}
      <T color={colors.muted}>Tap Save item to keep your changes.</T>
      {photoTaker.element}
      {scanFor ? <Scanner onClose={() => setScanFor(null)} onCode={(code) => { set(scanFor)(code); setScanFor(null); }} /> : null}
    </Page>
  );
}
