import React from 'react';
import { Pressable, View } from 'react-native';
import { useApp } from '../app-context';
import { Item, unitWord } from '../db';
import { fmtIso, isoDate, peso, qtyText } from '../format';
import { Photo, T } from '../ui';

export const ItemRow = React.memo(function ItemRow({ item, onPress }: { item: Item; onPress(): void }) {
  const { colors } = useApp();
  const low = item.stock <= item.low_at;
  const soon = item.expiry && item.stock > 0 && item.expiry <= isoDate(Date.now() + 30 * 86400000);
  const expired = item.expiry && item.expiry < isoDate(Date.now());
  return (
    <Pressable accessibilityRole="button" onPress={onPress}
      style={({ pressed }) => ({ flexDirection: 'row', gap: 12, alignItems: 'center', backgroundColor: colors.card, borderRadius: 14, padding: 10, opacity: pressed ? 0.7 : 1 })}>
      <Photo name={item.thumb} size={72} />
      <View style={{ flex: 1 }}>
        <T bold size={20}>{item.name}</T>
        <T size={22}>{peso(item.price)}{item.unit === 'pc' ? '' : ` / ${item.unit}`}</T>
        <T color={low ? colors.warn : colors.muted} bold={low}>
          {low ? 'Low: ' : ''}{qtyText(item.stock)} {unitWord(item.unit, false, true)} left
        </T>
        {item.expiry && item.stock > 0 ? (
          <T size={16} color={soon ? colors.warn : colors.muted} bold={!!soon}>{expired ? 'Expired ' : 'Expires '}{fmtIso(item.expiry)}</T>
        ) : null}
      </View>
    </Pressable>
  );
});
