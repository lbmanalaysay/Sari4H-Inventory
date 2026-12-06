import React, { useState } from 'react';
import { View } from 'react-native';
import { useApp } from '../app-context';
import { peso } from '../format';
import { T } from '../ui';

export interface Line { name: string; values: number[]; color: string }

/** A simple line graph drawn with plain views, so it needs no extra library. */
export function LineChart({ labels, lines, height = 190 }: { labels: string[]; lines: Line[]; height?: number }) {
  const { colors } = useApp();
  const [w, setW] = useState(0);
  const padX = 10, padY = 14;
  const n = labels.length;
  const max = Math.max(1, ...lines.flatMap((l) => l.values));
  const x = (i: number) => padX + (n <= 1 ? (w - 2 * padX) / 2 : (i * (w - 2 * padX)) / (n - 1));
  const y = (v: number) => height - padY - (v / max) * (height - 2 * padY);
  return (
    <View style={{ gap: 6 }}>
      <View style={{ flexDirection: 'row', gap: 16, flexWrap: 'wrap' }}>
        {lines.map((l) => (
          <View key={l.name} style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
            <View style={{ width: 22, height: 4, borderRadius: 2, backgroundColor: l.color }} />
            <T size={15}>{l.name}</T>
          </View>
        ))}
        <T size={15} color={colors.muted}>Highest {peso(max)}</T>
      </View>
      <View accessibilityLabel="Line graph" onLayout={(e) => setW(e.nativeEvent.layout.width)}
        style={{ height, borderRadius: 12, borderWidth: 1, borderColor: colors.border, overflow: 'hidden' }}>
        {[0.25, 0.5, 0.75].map((f) => <View key={f} style={{ position: 'absolute', left: 0, right: 0, top: padY + f * (height - 2 * padY), height: 1, backgroundColor: colors.border, opacity: 0.35 }} />)}
        {w > 0 ? lines.map((l) => (
          <React.Fragment key={l.name}>
            {l.values.slice(1).map((v, i) => {
              const x1 = x(i), y1 = y(l.values[i]), x2 = x(i + 1), y2 = y(v);
              const len = Math.hypot(x2 - x1, y2 - y1);
              return <View key={i} style={{ position: 'absolute', left: (x1 + x2) / 2 - len / 2, top: (y1 + y2) / 2 - 1.5, width: len, height: 3, backgroundColor: l.color, transform: [{ rotate: `${Math.atan2(y2 - y1, x2 - x1)}rad` }] }} />;
            })}
            {l.values.map((v, i) => <View key={'d' + i} style={{ position: 'absolute', left: x(i) - 4, top: y(v) - 4, width: 8, height: 8, borderRadius: 4, backgroundColor: l.color }} />)}
          </React.Fragment>
        )) : null}
      </View>
      <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
        <T size={14} color={colors.muted}>{labels[0]}</T>
        {n > 2 ? <T size={14} color={colors.muted}>{labels[Math.floor((n - 1) / 2)]}</T> : null}
        <T size={14} color={colors.muted}>{labels[n - 1]}</T>
      </View>
    </View>
  );
}
