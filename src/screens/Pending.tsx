import React, { useCallback, useEffect, useState } from 'react';
import { View } from 'react-native';
import { useApp, useDb } from '../app-context';
import { unitWord, Unit } from '../db';
import { fmtDate, fmtTime, peso, qtyText } from '../format';
import { providerLabel } from '../load';
import { cancelPending, confirmPendingLoad, confirmPendingSale, listPending, pendingLines, pendingLoad, PendingRow } from '../pending';
import { limitState, PersonSummary, getPerson } from '../utang';
import { Btn, Card, Page, T, useDialog } from '../ui';
import { Checkout } from './Checkout';
import { PersonPicker } from './PersonPicker';

/** Orders and loads that are set aside until the customer pays. */
export function PendingPage({ onClose, onChanged }: { onClose(): void; onChanged(): void }) {
  const db = useDb();
  const { colors } = useApp();
  const { confirm, notify } = useDialog();
  const [rows, setRows] = useState<PendingRow[] | null>(null);
  const [paying, setPaying] = useState<PendingRow | null>(null);
  const [picking, setPicking] = useState<PendingRow | null>(null);
  const reload = useCallback(async () => { setRows(await listPending(db)); onChanged(); }, [db, onChanged]);
  useEffect(() => { reload(); }, [reload]);

  const cancel = async (r: PendingRow) => {
    if (!(await confirm('Cancel this order?', r.kind === 'sale' && r.hold ? 'The items go back to your stock.' : 'It will be removed from the pending list.', 'Yes, cancel order', 'Keep it'))) return;
    await cancelPending(db, r.id);
    await reload();
  };
  const loadDone = async (r: PendingRow) => {
    const l = pendingLoad(r);
    if (!(await confirm('Customer paid?', `${providerLabel(l.provider)} load ${peso(l.amount)} to ${r.number}. Collect ${peso(l.amount + l.fee)}. Save it as done?`, 'Yes, saved'))) return;
    try { await confirmPendingLoad(db, r.id); await reload(); await notify('Saved', 'The load was recorded.'); } catch (e) { notify('Not saved', (e as Error).message); }
  };
  const onUtang = async (r: PendingRow, p: PersonSummary) => {
    try {
      const person = await getPerson(db, p.id);
      if (!person) throw new Error('That person is not in the utang list any more.');
      if (limitState(person, r.total) === 'over' &&
        !(await confirm('Over the limit', `${person.name} would owe more than the ${peso(person.limit_amount!)} limit. Add anyway?`, 'Add anyway'))) return;
      await confirmPendingSale(db, r.id, 0, person.id);
      await reload();
      notify('Added to utang', `${person.name} now owes ${peso(person.balance + r.total)}.`);
    } catch (e) { notify('Not saved', (e as Error).message); }
  };

  return (
    <Page title="Pending orders" onClose={onClose}>
      {rows && !rows.length ? <T color={colors.muted}>Nothing is waiting. In the cart, tap PENDING to set an order aside until the customer pays.</T> : null}
      {(rows ?? []).map((r) => (
        <Card key={r.id}>
          <T bold>{fmtDate(r.created_at)} {fmtTime(r.created_at)}{r.note ? `  ${r.note}` : ''}</T>
          {r.kind === 'sale'
            ? pendingLines(r).map((l, i) => <T key={i} color={colors.muted}>{qtyText(l.qty)} {l.pack ? 'pack' : ''} {l.name}</T>)
            : <T color={colors.muted}>{providerLabel(pendingLoad(r).provider)} load {peso(pendingLoad(r).amount)} to {r.number}</T>}
          <T size={26} bold>{peso(r.total)}</T>
          {r.kind === 'sale' ? (
            <>
              <Btn kind="go" height={60} label="Paid in cash" onPress={() => setPaying(r)} />
              <Btn label="Put on utang" onPress={() => setPicking(r)} />
            </>
          ) : <Btn kind="go" height={60} label="Paid, loaded" onPress={() => loadDone(r)} />}
          <Btn kind="danger" label="Cancel order" onPress={() => cancel(r)} />
        </Card>
      ))}
      {paying ? (
        <Checkout total={paying.total} onClose={() => setPaying(null)}
          onPay={async (cash) => {
            await confirmPendingSale(db, paying.id, cash);
            setPaying(null);
            await reload();
            notify('Sale saved', `Change: ${peso(cash - paying.total)}`);
          }} />
      ) : null}
      {picking ? <PersonPicker onClose={() => setPicking(null)} onPick={(p) => { const r = picking; setPicking(null); onUtang(r, p); }} /> : null}
    </Page>
  );
}
