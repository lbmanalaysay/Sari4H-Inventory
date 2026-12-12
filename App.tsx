import { SQLiteProvider } from 'expo-sqlite';
import { StatusBar } from 'expo-status-bar';
import React, { useEffect, useState } from 'react';
import { BackHandler, Pressable, View } from 'react-native';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import { AppProvider, useApp } from './src/app-context';
import { CartLine, migrate } from './src/db';
import { Items } from './src/screens/Items';
import { Reports } from './src/screens/Reports';
import { Utang } from './src/screens/Utang';
import { PinProvider, usePin } from './src/pin-ui';
import { Sell } from './src/screens/Sell';
import { Settings } from './src/screens/Settings';
import { Setup } from './src/screens/Setup';
import { DialogProvider, T } from './src/ui';

const TABS = ['Sell', 'Items', 'Utang', 'Reports', 'Settings'] as const;

function Shell() {
  const { colors, settings, size } = useApp();
  const [tab, setTab] = useState<(typeof TABS)[number]>('Sell');
  const { requirePin } = usePin();
  const [cart, setCart] = useState<CartLine[]>([]); // kept here so switching tabs does not empty it
  const [target, setTarget] = useState<{ id: number; name: string } | null>(null); // utang being added to

  useEffect(() => {
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      if (tab === 'Sell') return false;
      setTab('Sell');
      return true;
    });
    return () => sub.remove();
  }, [tab]);

  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: colors.bg }}>
      <StatusBar style={settings.dark ? 'light' : 'dark'} />
      <Setup />
      <View style={{ flex: 1 }}>
        {tab === 'Sell' ? <Sell cart={cart} setCart={setCart} target={target} setTarget={setTarget} onOpenSettings={() => setTab('Settings')} />
          : tab === 'Items' ? <Items />
          : tab === 'Utang' ? <Utang onAddItems={(p) => { setTarget(p); setTab('Sell'); }} />
          : tab === 'Reports' ? <Reports /> : <Settings />}
      </View>
      <View style={{ flexDirection: 'row', backgroundColor: colors.card }}>
        {TABS.map((name) => (
          <Pressable key={name} accessibilityRole="tab" accessibilityState={{ selected: tab === name }} onPress={async () => { if (name === 'Reports' && tab !== 'Reports' && !(await requirePin())) return; setTab(name); }}
            style={{ flex: 1, minHeight: size(66), alignItems: 'center', justifyContent: 'center', borderTopWidth: 5,
              borderTopColor: tab === name ? colors.accent : 'transparent' }}>
            <T bold size={16} numberOfLines={1} adjustsFontSizeToFit>{name}</T>
          </Pressable>
        ))}
      </View>
    </SafeAreaView>
  );
}

export default function App() {
  const [epoch, setEpoch] = useState(0); // changing this reopens all data, used after a restore
  return (
    <SafeAreaProvider>
      <SQLiteProvider key={epoch} databaseName="tindahan.db" onInit={(db) => migrate(db as never)}>
        <AppProvider restart={() => setEpoch((e) => e + 1)}>
          <DialogProvider>
            <PinProvider>
              <Shell />
            </PinProvider>
          </DialogProvider>
        </AppProvider>
      </SQLiteProvider>
    </SafeAreaProvider>
  );
}
