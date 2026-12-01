import { SQLiteProvider } from 'expo-sqlite';
import { StatusBar } from 'expo-status-bar';
import React, { useEffect, useState } from 'react';
import { BackHandler, Pressable, View } from 'react-native';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import { AppProvider, useApp } from './src/app-context';
import { CartLine, migrate } from './src/db';
import { Items } from './src/screens/Items';
import { Sales } from './src/screens/Sales';
import { Sell } from './src/screens/Sell';
import { Settings } from './src/screens/Settings';
import { DialogProvider, T } from './src/ui';

const TABS = ['Sell', 'Items', 'Sales', 'Settings'] as const;

function Shell() {
  const { colors, settings, size } = useApp();
  const [tab, setTab] = useState<(typeof TABS)[number]>('Sell');
  const [cart, setCart] = useState<CartLine[]>([]); // kept here so switching tabs does not empty it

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
      <View style={{ flex: 1 }}>
        {tab === 'Sell' ? <Sell cart={cart} setCart={setCart} /> : tab === 'Items' ? <Items /> : tab === 'Sales' ? <Sales /> : <Settings />}
      </View>
      <View style={{ flexDirection: 'row', backgroundColor: colors.card }}>
        {TABS.map((name) => (
          <Pressable key={name} accessibilityRole="tab" accessibilityState={{ selected: tab === name }} onPress={() => setTab(name)}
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
  return (
    <SafeAreaProvider>
      <SQLiteProvider databaseName="tindahan.db" onInit={(db) => migrate(db as never)}>
        <AppProvider>
          <DialogProvider>
            <Shell />
          </DialogProvider>
        </AppProvider>
      </SQLiteProvider>
    </SafeAreaProvider>
  );
}
