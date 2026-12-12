import React, { useEffect, useState } from 'react';
import { View } from 'react-native';
import { SCALES, useApp, useDb } from '../app-context';
import { Btn, Page, Row, T } from '../ui';

/** Shown once on a brand new install: pick the text size and the look. Stores that already have items skip it. */
export function Setup() {
  const db = useDb();
  const { settings: s, update } = useApp();
  const [show, setShow] = useState(false);
  useEffect(() => {
    if (s.setupDone) return;
    db.getFirstAsync<{ n: number }>('SELECT COUNT(*) AS n FROM items', []).then((r) => {
      if ((r?.n ?? 0) > 0) update({ setupDone: true }); else setShow(true);
    });
  }, [db, s.setupDone, update]);
  if (!show || s.setupDone) return null;
  const done = () => { update({ setupDone: true }); setShow(false); };
  return (
    <Page title="Welcome" onClose={done} footer={<Btn kind="go" height={72} label="Start" onPress={done} />}>
      <T size={24} bold>Let us make it easy to read.</T>
      <T size={22}>Sample: Sardines ₱25.00</T>
      <T bold>Text size: {s.textStep + 1} of {SCALES.length}</T>
      <Row>
        <Btn flex height={64} label="Smaller" disabled={s.textStep === 0} onPress={() => update({ textStep: s.textStep - 1 })} />
        <Btn flex height={64} label="Bigger" disabled={s.textStep === SCALES.length - 1} onPress={() => update({ textStep: s.textStep + 1 })} />
      </Row>
      <T bold>Look</T>
      <Row>
        <Btn flex height={64} kind={s.dark ? 'picked' : 'plain'} label="Dark" onPress={() => update({ dark: true })} />
        <Btn flex height={64} kind={s.dark ? 'plain' : 'picked'} label="Light" onPress={() => update({ dark: false })} />
      </Row>
      <View><T color="#888">Next: open Items and add your first item. Tap the ? at the top of any screen for help. You can change all of this later in Settings.</T></View>
    </Page>
  );
}
