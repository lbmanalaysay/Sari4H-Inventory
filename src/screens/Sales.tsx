import { useSQLiteContext } from 'expo-sqlite';
import React, { useCallback, useEffect, useState } from 'react';
import { FlatList, View } from 'react-native';
import { useApp } from '../app-context';
import { Db, Sale, SaleLine, salesBetween, voidSale } from '../db';
import { peso, qtyText } from '../format';
import { Btn, Row, T, useDialog } from '../ui';

const dayStart = (d: Date, add = 0) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + add);

export function Sales() {
  const db = useSQLiteContext() as unknown as Db;
  const { colors } = useApp();
  const { confirm } = useDialog();
  const [day, setDay] = useState(() => dayStart(new Date()));
  const [sales, setSales] = useState<(Sale & { lines: SaleLine[] })[]>([]);
  const load = useCallback(
    () => salesBetween(db, day.getTime(), dayStart(day, 1).getTime()).then(setSales),
    [db, day],
  );
  useEffect(() => { load(); }, [load]);
  const good = sales.filter((s) => !s.voided_at);
  const isToday = day.getTime() >= dayStart(new Date()).getTime();

  return (
    <View style={{ flex: 1, padding: 16, gap: 10 }}>
      <Row>
        <Btn flex label="Previous day" onPress={() => setDay(dayStart(day, -1))} />
        <Btn flex label="Next day" disabled={isToday} onPress={() => setDay(dayStart(day, 1))} />
      </Row>
      <T size={20}>{day.toDateString()}</T>
      <T>Sales total ({good.length})</T>
      <T size={40} bold>{peso(good.reduce((s, x) => s + x.total, 0))}</T>
      <FlatList data={sales} keyExtractor={(s) => String(s.id)} contentContainerStyle={{ gap: 10 }}
        ListEmptyComponent={<T color={colors.muted}>No sales on this day.</T>}
        renderItem={({ item: s }) => (
          <View style={{ backgroundColor: s.voided_at ? undefined : colors.card, borderColor: colors.border, borderWidth: s.voided_at ? 2 : 0, borderRadius: 14, padding: 14, gap: 6 }}>
            <T bold color={s.voided_at ? colors.muted : colors.text}>
              {new Date(s.created_at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}  {peso(s.total)}{s.voided_at ? '  (cancelled)' : ''}
            </T>
            {s.lines.map((l) => (
              <T key={l.id} color={colors.muted}>{qtyText(l.qty)} {l.pack ? 'pack' : l.unit} {l.name} — {peso(l.total)}</T>
            ))}
            {s.voided_at ? null : (
              <Btn label="Cancel this sale" onPress={async () => {
                if (!(await confirm('Cancel this sale?', `${peso(s.total)} will be removed from the total and the stock returned.`, 'Cancel the sale'))) return;
                await voidSale(db, s.id);
                load();
              }} />
            )}
          </View>
        )} />
    </View>
  );
}
