import React, { useRef, useState } from 'react';
import { View } from 'react-native';
import { useApp } from '../app-context';
import { moneyInput, parseMoney, peso } from '../format';
import { Btn, Field, Page, T, useDialog } from '../ui';

export function Checkout({ total, onPay, onClose }: { total: number; onPay(cash: number): Promise<void>; onClose(): void }) {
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
