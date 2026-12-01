import React, { useState } from 'react';
import { ScrollView } from 'react-native';
import { SCALES, useApp } from '../app-context';
import { photoStorage } from '../photos';
import { Btn, Row, T } from '../ui';

export function Settings() {
  const { settings: s, update, colors, feedback } = useApp();
  const [storage] = useState(photoStorage);
  const stepper = (label: string, key: 'textStep' | 'buttonStep') => (
    <>
      <T bold>{label}: {s[key] + 1} of {SCALES.length}</T>
      <Row>
        <Btn flex label="Smaller" disabled={s[key] === 0} onPress={() => update({ [key]: s[key] - 1 })} />
        <Btn flex label="Bigger" disabled={s[key] === SCALES.length - 1} onPress={() => update({ [key]: s[key] + 1 })} />
      </Row>
    </>
  );
  return (
    <ScrollView contentContainerStyle={{ padding: 16, gap: 12 }}>
      <T size={28} bold>Settings</T>
      <Row>
        <Btn flex kind={s.dark ? 'picked' : 'plain'} label="Dark" onPress={() => update({ dark: true })} />
        <Btn flex kind={s.dark ? 'plain' : 'picked'} label="Light" onPress={() => update({ dark: false })} />
      </Row>
      {stepper('Text size', 'textStep')}
      <T size={22}>Sample: Sardines ₱25.00</T>
      {stepper('Button size', 'buttonStep')}
      <Btn label={`Scan sound: ${s.sound ? 'On' : 'Off'}`} onPress={() => update({ sound: !s.sound })} />
      <Btn label={`Vibration: ${s.vibrate ? 'On' : 'Off'}`} onPress={() => update({ vibrate: !s.vibrate })} />
      <Btn label="Test sound and vibration" onPress={feedback} />
      <T>Item photos: {Math.ceil(storage.count / 2)}, using {(storage.bytes / 1048576).toFixed(1)} MB</T>
      <T color={colors.warn}>Backup is not available yet. Uninstalling the app or clearing its data erases all records.</T>
    </ScrollView>
  );
}
