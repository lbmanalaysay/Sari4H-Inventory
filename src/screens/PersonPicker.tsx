import React, { useEffect, useState } from 'react';
import { Pressable, View } from 'react-native';
import { useApp, useDb } from '../app-context';
import { peso } from '../format';
import { Btn, Field, Page, T, useDialog } from '../ui';
import { listPersons, PersonSummary, savePerson } from '../utang';

/** Choose who the utang is for, or add a new person on the spot. */
export function PersonPicker({ onPick, onClose }: { onPick(p: PersonSummary): void; onClose(): void }) {
  const db = useDb();
  const { colors } = useApp();
  const { notify } = useDialog();
  const [people, setPeople] = useState<PersonSummary[]>([]);
  const [search, setSearch] = useState('');
  const [name, setName] = useState('');
  useEffect(() => { listPersons(db).then(setPeople); }, [db]);
  const shown = people.filter((p) => p.name.toLowerCase().includes(search.trim().toLowerCase()));

  const add = async () => {
    try {
      const id = await savePerson(db, { name, phone: null, limit_amount: null });
      const all = await listPersons(db);
      onPick(all.find((p) => p.id === id)!);
    } catch (e) { notify('Not added', (e as Error).message); }
  };

  return (
    <Page title="Whose utang?" onClose={onClose}>
      <Field label="Search name" value={search} onChangeText={setSearch} selectTextOnFocus={false} />
      {shown.map((p) => (
        <Pressable key={p.id} accessibilityRole="button" onPress={() => onPick(p)}
          style={({ pressed }) => ({ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', backgroundColor: colors.card, borderRadius: 14, padding: 16, opacity: pressed ? 0.7 : 1 })}>
          <T bold size={21} style={{ flex: 1 }}>{p.name}</T>
          <T color={p.balance ? colors.danger : colors.muted} bold>{p.balance ? peso(p.balance) : 'No utang'}</T>
        </Pressable>
      ))}
      {!shown.length ? <T color={colors.muted}>No one with that name yet.</T> : null}
      <View style={{ gap: 10, marginTop: 10 }}>
        <T bold>New person</T>
        <Field label="Name" value={name} onChangeText={setName} selectTextOnFocus={false} />
        <Btn kind="accent" label="Add and choose" disabled={!name.trim()} onPress={add} />
      </View>
    </Page>
  );
}
