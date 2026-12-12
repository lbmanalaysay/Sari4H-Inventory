import { useSQLiteContext } from 'expo-sqlite';
import React, { useCallback, useEffect, useState } from 'react';
import { FlatList, View } from 'react-native';
import { useApp } from '../app-context';
import { Db, findByBarcode, Item, searchItems } from '../db';
import { Btn, Field, Row, T, TitleRow } from '../ui';
import { ItemForm } from './ItemForm';
import { ItemRow } from './ItemRow';
import { Scanner } from './Scanner';

export function Items() {
  const db = useSQLiteContext() as unknown as Db;
  const { colors } = useApp();
  const [search, setSearch] = useState('');
  const [items, setItems] = useState<Item[]>([]);
  const [lowOnly, setLowOnly] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [form, setForm] = useState<{ item?: Item; barcode?: string } | null>(null);
  const [version, setVersion] = useState(0);

  useEffect(() => {
    let current = true;
    searchItems(db, search).then((r) => { if (current) setItems(r); });
    return () => { current = false; };
  }, [db, search, version]);

  const close = useCallback(() => { setForm(null); setVersion((v) => v + 1); }, []);
  const shown = lowOnly ? items.filter((i) => i.stock <= i.low_at) : items;

  return (
    <View style={{ flex: 1, padding: 16, gap: 10 }}>
      <TitleRow title="Items" help="Scan or add every item once, with its price and a photo. Tap an item to change its price or stock. Mistakes in stock can be undone inside the item." />
      <Row>
        <Btn flex kind="accent" height={64} label="Scan item" onPress={() => setScanning(true)} />
        <Btn flex height={64} label="Add without barcode" onPress={() => setForm({})} />
      </Row>
      <Field label="Search item" value={search} onChangeText={setSearch} placeholder="Type item name" selectTextOnFocus={false} />
      <Btn kind={lowOnly ? 'picked' : 'plain'} label={lowOnly ? 'Showing low stock. Show all' : 'Show low stock only'} onPress={() => setLowOnly(!lowOnly)} />
      <FlatList data={shown} keyExtractor={(i) => String(i.id)} keyboardShouldPersistTaps="handled"
        contentContainerStyle={{ gap: 10 }} initialNumToRender={8} windowSize={7}
        ListEmptyComponent={<T color={colors.muted}>No items to show.</T>}
        renderItem={({ item }) => <ItemRow item={item} onPress={() => setForm({ item })} />} />
      {scanning ? (
        <Scanner onClose={() => setScanning(false)} onCode={async (code) => {
          setScanning(false);
          const found = await findByBarcode(db, code);
          setForm(found ? { item: found.item } : { barcode: code });
        }} />
      ) : null}
      {form ? <ItemForm item={form.item} barcode={form.barcode} onClose={close} onSaved={close} /> : null}
    </View>
  );
}
