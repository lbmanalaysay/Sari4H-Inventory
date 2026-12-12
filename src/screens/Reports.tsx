import React, { useCallback, useEffect, useState } from 'react';
import { ScrollView, View } from 'react-native';
import { useApp, useDb } from '../app-context';
import { shareCsv } from '../backup-files';
import { Sale, SaleLine, salesBetween, Unit, unitWord, voidSale } from '../db';
import {
  fmtDate, fmtIso, fmtTime, isoDate, parseMoney, peso, Period, periodLabel, periodRange, qtyText, shiftPeriod,
} from '../format';
import { KIND_LABEL, LoadTx, loadBetween, providerLabel, voidLoad } from '../load';
import { usePin } from '../pin-ui';
import { Item } from '../db';
import {
  addExpense, cancelExpense, Expense, expensesBetween, expiring, lowStock, report, reportCsv, Report, salesSeries, Series,
} from '../reports';
import { LineChart } from './LineChart';
import { Btn, Card, Field, Page, PERIOD_OPTIONS, Row, Seg, T, useDialog, TitleRow } from '../ui';

export function Reports() {
  const db = useDb();
  const { colors, settings } = useApp();
  const { notify } = useDialog();
  const [period, setPeriod] = useState<Period>('day');
  const [anchor, setAnchor] = useState(Date.now());
  const [r, setR] = useState<Report | null>(null);
  const [low, setLow] = useState<Item[]>([]);
  const [soon, setSoon] = useState<Item[]>([]);
  const [series, setSeries] = useState<Series | null>(null);
  const [sub, setSub] = useState<'sales' | 'load' | 'expenses' | null>(null);
  const [version, setVersion] = useState(0);
  const [from, to] = periodRange(period, anchor);
  const isCurrent = to > Date.now();
  const refresh = useCallback(() => setVersion((v) => v + 1), []);

  useEffect(() => {
    let current = true;
    (async () => {
      const rep = await report(db, from, to);
      const l = await lowStock(db);
      const e = await expiring(db, settings.expiryDays);
      const ser = period === 'day' ? null : await salesSeries(db, period, anchor);
      if (current) { setR(rep); setLow(l); setSoon(e); setSeries(ser); }
    })();
    return () => { current = false; };
  }, [db, from, to, period, anchor, version, settings.expiryDays]);

  const exportCsv = async () => {
    try {
      const text = await reportCsv(db, period, anchor, from, to);
      await shareCsv(`tindahan-${period}-${isoDate(from)}.csv`, text);
    } catch (e) { notify('Could not export', (e as Error).message); }
  };

  const today = isoDate(Date.now());
  return (
    <ScrollView contentContainerStyle={{ padding: 16, gap: 12 }}>
      <TitleRow title="Reports" help="Choose Day, Month or Year, then Earlier or Later. Tap Export report to share the numbers as a spreadsheet file. Item sales and the graph are here too." />
      <Seg options={PERIOD_OPTIONS} value={period} onChange={(k) => { setPeriod(k); setAnchor(Date.now()); }} />
      <Row>
        <Btn flex label="Earlier" onPress={() => setAnchor(shiftPeriod(period, anchor, -1))} />
        <Btn flex label="Later" disabled={isCurrent} onPress={() => setAnchor(shiftPeriod(period, anchor, 1))} />
      </Row>
      <T size={22} bold>{periodLabel(period, anchor)}</T>
      {r ? (
        <>
          <Card>
            <T>Item sales ({r.salesCount})</T>
            <T size={40} bold>{peso(r.sales)}</T>
            {r.onUtang ? <T color={colors.muted}>{peso(r.onUtang)} of this is on utang</T> : null}
          </Card>
          <Row>
            <View style={{ flex: 1 }}><Card tone="good"><T size={15}>Item profit</T><T size={24} bold color={colors.go}>{peso(r.profit)}</T></Card></View>
            <View style={{ flex: 1 }}><Card><T size={15}>Load and GCash fees</T><T size={24} bold>{peso(r.loadFees)}</T></Card></View>
          </Row>
          <Row>
            <View style={{ flex: 1 }}><Card><T size={15}>Expenses</T><T size={24} bold>{peso(r.expenses)}</T></Card></View>
            <View style={{ flex: 1 }}><Card tone="good"><T size={15}>Net profit</T><T size={24} bold color={r.net < 0 ? colors.danger : colors.go}>{peso(r.net)}</T></Card></View>
          </Row>
          <Card><T size={15}>Utang payments received</T><T size={24} bold>{peso(r.payments)}</T></Card>
          {series ? (
            <Card>
              <T bold>{period === 'month' ? 'Each day of the month' : 'Each month of the year'}</T>
              <LineChart labels={series.labels} lines={[{ name: 'Sales', values: series.sales, color: colors.link }, { name: 'Profit', values: series.profit, color: colors.go }]} />
            </Card>
          ) : null}
          {r.zeroCostSold ? <T size={15} color={colors.warn}>Some sold items have no cost price, so the profit shown is too high. Fill in cost prices in Items.</T> : null}
          <T size={15} color={colors.muted}>Profit counts items when they are sold, even if they are on utang.</T>
          <T size={22} bold>Items sold</T>
          {!r.items.length ? <T color={colors.muted}>Nothing sold in this period.</T> : null}
          {r.items.map((i, k) => (
            <Card key={k}>
              <Row><T style={{ flex: 1 }} bold>{i.name}</T><T bold>{peso(i.total)}</T></Row>
              <T color={colors.muted}>{qtyText(i.qty)} {unitWord(i.unit as Unit, !!i.pack, true)}</T>
            </Card>
          ))}
        </>
      ) : null}
      <Btn label="Sales list (cancel a sale)" onPress={() => setSub('sales')} />
      <Btn label="Load and GCash list" onPress={() => setSub('load')} />
      <Btn label="Expenses" onPress={() => setSub('expenses')} />
      <Btn kind="accent" height={60} label="Export report (Excel file)" onPress={exportCsv} />

      <T size={22} bold style={{ marginTop: 10 }}>Stock alerts</T>
      {!low.length && !soon.length ? <T color={colors.muted}>Nothing is low or expiring.</T> : null}
      {low.length ? (
        <Card tone="warn">
          <T bold color={colors.warn}>Low stock: buy more</T>
          {low.map((i) => <T key={i.id}>{i.name}: {qtyText(i.stock)} {unitWord(i.unit, false, true)} left</T>)}
        </Card>
      ) : null}
      {soon.length ? (
        <Card tone="warn">
          <T bold color={colors.warn}>Expiring within {settings.expiryDays} days</T>
          {soon.map((i) => <T key={i.id}>{i.name}: {i.expiry! < today ? 'expired' : 'expires'} {fmtIso(i.expiry!)} ({qtyText(i.stock)} left)</T>)}
        </Card>
      ) : null}

      {sub === 'sales' ? <SalesPage from={from} to={to} label={periodLabel(period, anchor)} onClose={() => { setSub(null); refresh(); }} /> : null}
      {sub === 'load' ? <LoadListPage from={from} to={to} label={periodLabel(period, anchor)} onClose={() => { setSub(null); refresh(); }} /> : null}
      {sub === 'expenses' ? <ExpensesPage from={from} to={to} label={periodLabel(period, anchor)} onClose={() => { setSub(null); refresh(); }} /> : null}
    </ScrollView>
  );
}

type PageProps = { from: number; to: number; label: string; onClose(): void };

function SalesPage({ from, to, label, onClose }: PageProps) {
  const db = useDb();
  const { colors } = useApp();
  const { confirm, notify } = useDialog();
  const { requirePin } = usePin();
  const [sales, setSales] = useState<(Sale & { lines: SaleLine[] })[]>([]);
  const load = useCallback(() => salesBetween(db, from, to).then(setSales), [db, from, to]);
  useEffect(() => { load(); }, [load]);
  return (
    <Page title={`Sales: ${label}`} onClose={onClose}>
      {!sales.length ? <T color={colors.muted}>No sales in this period.</T> : null}
      {sales.map((s) => (
        <Card key={s.id} tone={s.voided_at ? 'quiet' : undefined}>
          <T bold color={s.voided_at ? colors.muted : colors.text}>
            {fmtDate(s.created_at)} {fmtTime(s.created_at)}  {peso(s.total)}{s.kind === 'utang' ? `  (utang: ${s.person_name ?? ''})` : ''}{s.voided_at ? '  (cancelled)' : ''}
          </T>
          {s.lines.map((l) => <T key={l.id} color={colors.muted}>{qtyText(l.qty)} {l.pack ? 'pack' : l.unit} {l.name}: {peso(l.total)}</T>)}
          {s.voided_at ? null : (
            <Btn label="Cancel this sale" onPress={async () => {
              if (!(await requirePin())) return;
              if (!(await confirm('Cancel this sale?', `${peso(s.total)} will be removed from the totals and the stock returned.`, 'Cancel the sale'))) return;
              try { await voidSale(db, s.id); await load(); } catch (e) { notify('Not cancelled', (e as Error).message); }
            }} />
          )}
        </Card>
      ))}
    </Page>
  );
}

function LoadListPage({ from, to, label, onClose }: PageProps) {
  const db = useDb();
  const { colors } = useApp();
  const { confirm, notify } = useDialog();
  const { requirePin } = usePin();
  const [list, setList] = useState<LoadTx[]>([]);
  const load = useCallback(() => loadBetween(db, from, to).then(setList), [db, from, to]);
  useEffect(() => { load(); }, [load]);
  return (
    <Page title={`Load and GCash: ${label}`} onClose={onClose}>
      {!list.length ? <T color={colors.muted}>Nothing in this period.</T> : null}
      {list.map((t) => (
        <Card key={t.id} tone={t.voided_at ? 'quiet' : undefined}>
          <T bold color={t.voided_at ? colors.muted : colors.text}>
            {fmtDate(t.created_at)} {fmtTime(t.created_at)}  {KIND_LABEL[t.kind]}{t.kind === 'load' ? ` ${providerLabel(t.provider)}` : ''}  {peso(t.amount)}{t.voided_at ? '  (cancelled)' : ''}
          </T>
          <T color={colors.muted}>Fee {peso(t.fee)}{t.number ? `  ${t.number}` : ''}{t.ref ? `  Ref ${t.ref}` : ''}{t.person_name ? `  Utang: ${t.person_name}` : ''}{t.receipt ? '  Receipt saved' : ''}</T>
          {t.voided_at ? null : (
            <Btn label="Cancel this" onPress={async () => {
              if (!(await requirePin())) return;
              if (!(await confirm('Cancel this?', `${KIND_LABEL[t.kind]} ${peso(t.amount)} will be removed and the wallet balance restored.`, 'Cancel it'))) return;
              try { await voidLoad(db, t.id); await load(); } catch (e) { notify('Not cancelled', (e as Error).message); }
            }} />
          )}
        </Card>
      ))}
    </Page>
  );
}

const EXPENSE_IDEAS = ['Ice', 'Electricity', 'Transport', 'Supplies', 'Other'];

function ExpensesPage({ from, to, label, onClose }: PageProps) {
  const db = useDb();
  const { colors } = useApp();
  const { confirm, notify } = useDialog();
  const { requirePin } = usePin();
  const [list, setList] = useState<Expense[]>([]);
  const [amount, setAmount] = useState('');
  const [note, setNote] = useState('');
  const load = useCallback(() => expensesBetween(db, from, to).then(setList), [db, from, to]);
  useEffect(() => { load(); }, [load]);
  const total = list.reduce((s, e) => s + e.amount, 0);
  const save = async () => {
    try {
      const a = parseMoney(amount);
      if (a === null) throw new Error('Please check the amount.');
      await addExpense(db, a, note);
      setAmount(''); setNote('');
      await load();
    } catch (e) { notify('Not saved', (e as Error).message); }
  };
  return (
    <Page title={`Expenses: ${label}`} onClose={onClose}>
      <Card><T>Total expenses</T><T size={34} bold>{peso(total)}</T></Card>
      <T bold>Add an expense (today)</T>
      <Field label="Amount" value={amount} onChangeText={setAmount} keyboardType="decimal-pad" />
      <Field label="What for?" value={note} onChangeText={setNote} selectTextOnFocus={false} />
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
        {EXPENSE_IDEAS.map((n) => <Btn key={n} kind={note === n ? 'picked' : 'plain'} label={n} onPress={() => setNote(n)} />)}
      </View>
      <Btn kind="go" height={62} label="Save expense" disabled={!amount || !note.trim()} onPress={save} />
      {list.map((e) => (
        <Card key={e.id}>
          <Row><T style={{ flex: 1 }} bold>{e.note}</T><T bold>{peso(e.amount)}</T></Row>
          <T color={colors.muted}>{fmtDate(e.created_at)} {fmtTime(e.created_at)}</T>
          <Btn label="Cancel" onPress={async () => {
            if (!(await requirePin())) return;
            if (!(await confirm('Cancel this expense?', `${e.note}: ${peso(e.amount)}`, 'Cancel it'))) return;
            await cancelExpense(db, e.id);
            await load();
          }} />
        </Card>
      ))}
    </Page>
  );
}
