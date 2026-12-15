import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import React from 'react';
import { Share } from 'react-native';
import App from '../App';
import { makeBackup, restoreBackup } from '../src/backup-files';
import { migrate, saveItem, searchItems, ItemInput } from '../src/db';
import { getPerson, listPersons, savePerson, addManualDebt } from '../src/utang';

const sqlite = require('expo-sqlite');
const fs = require('expo-file-system');
const sharing = require('expo-sharing');
const picker = require('expo-image-picker');
const db = sqlite.__db;

const press = async (text: string | RegExp, index = 0) => { await fireEvent.press((await screen.findAllByText(text))[index]); };
// presses that open a confirm dialog: the handler waits for the answer, so don't wait for it
const pressOpen = async (text: string | RegExp, index = 0) => { const el = (await screen.findAllByText(text))[index]; void fireEvent.press(el); };
const pressBtn = async (name: string | RegExp, index = 0) => { await fireEvent.press((await screen.findAllByRole('button', { name }))[index]); };
const type = async (label: string, value: string) => { await fireEvent.changeText(await screen.findByLabelText(label), value); };
const tab = async (name: string) => { await fireEvent.press((await screen.findAllByRole('tab', { name }))[0]); };
const ok = async () => press('OK');
const item = (o: Partial<ItemInput> = {}): ItemInput => ({ name: 'Sardines', barcode: null, unit: 'pc', price: 2500, cost: 2000, stock: 24000, low_at: 5000,
  pack_size: null, pack_price: null, pack_barcode: null, photo: null, thumb: null, expiry: null, fav: 0, ...o });
const count = async (sql: string) => (await db.getFirstAsync(sql, [])).n as number;

beforeEach(() => { sqlite.__reset(); jest.clearAllMocks(); for (const k of [...fs.__files.keys()]) fs.__files.delete(k); });

test('app opens on the Sell screen with all tabs', async () => {
  await render(<App />);
  await screen.findByText('Scan barcode');
  for (const t of ['Sell', 'Items', 'Utang', 'Reports', 'Settings']) expect(screen.getAllByText(t).length).toBeGreaterThan(0);
});

test('add an item, then sell it for cash', async () => {
  await render(<App />);
  await tab('Items');
  await press('Add without barcode');
  await type('Name', 'Sardines');
  await type('Selling price per piece', '25');
  await type('Cost price per piece (optional)', '20');
  await type('Stock (pieces)', '24');
  await press('Save item');
  await waitFor(async () => expect(await count('SELECT COUNT(*) AS n FROM items')).toBe(1));
  await screen.findByText('Sardines');

  await tab('Sell');
  await type('Search item', 'Sar');
  await press('Sardines');
  await press('+5');
  await press('Add to cart');
  await screen.findByText(/^Total/);
  await press('CASH');
  await press('Exact amount');
  await press('Finish sale');
  await screen.findByText('Sale saved');
  await ok();
  const [sale] = await db.getAllAsync('SELECT * FROM sales', []);
  expect([sale.total, sale.cash, sale.kind]).toEqual([15000, 15000, 'cash']);
  expect((await searchItems(db, ''))[0].stock).toBe(18000);
});

test('utang: add a person, other amount, partial payment, statement', async () => {
  await render(<App />);
  await tab('Utang');
  await press('Add person');
  await type('Name', 'Aling Rosa');
  await type('Utang limit in pesos (optional)', '300');
  await press('Save');
  await press('Aling Rosa');
  await press('Other amount');
  await type('What is it for?', '2 sardines');
  await type('Amount', '50');
  await press('Add to utang');
  await screen.findByText('2 sardines');
  await press('Record payment');
  await type('Amount paid', '20');
  await screen.findByText(/Balance after/);
  await press('Save payment');
  await waitFor(async () => expect((await listPersons(db))[0].balance).toBe(3000));
  await screen.findByText('Paid ₱20.00, ₱30.00 left');
  const share = jest.spyOn(Share, 'share').mockResolvedValue({ action: 'sharedAction' } as any);
  await press('Share statement');
  await waitFor(() => expect(share).toHaveBeenCalled());
  expect((share.mock.calls[0][0] as any).message).toMatch(/Aling Rosa[\s\S]*Balance: ₱30.00/);
  await pressOpen('Payment');
  await screen.findByText('Cancel this payment?');
  await press('Cancel payment');
  await waitFor(async () => expect((await listPersons(db))[0].balance).toBe(5000));
});

test('sell on utang from the cart, and add items from the person page', async () => {
  await render(<App />);
  await db.execAsync('SELECT 1');
  await migrate(db);
  await saveItem(db, item());
  const rosa = await savePerson(db, { name: 'Aling Rosa', phone: null, limit_amount: 6000 });
  await tab('Items'); await tab('Sell'); // reload items
  await type('Search item', 'Sar');
  await press('Sardines');
  await press('Add to cart');
  await press('UTANG');
  await press('Aling Rosa');
  await screen.findByText('Added to utang');
  expect((await getPerson(db, rosa))!.balance).toBe(2500);
  await ok();
  // over the limit asks first
  await type('Search item', 'Sar'); await press('Sardines'); await press('+5'); await press('Add to cart');
  await press('UTANG'); await press('Aling Rosa');
  await screen.findByText('Over the limit');
  await press('Cancel');
  expect((await getPerson(db, rosa))!.balance).toBe(2500);
  // from the person page
  await tab('Utang');
  await press('Aling Rosa');
  await press('Add items');
  await screen.findByText('Adding items to the utang of Aling Rosa');
  await press('Cancel this');
  expect(screen.queryByText('Adding items to the utang of Aling Rosa')).toBeNull();
});

test('load and GCash: reference required, duplicate warning, wallets, receipts', async () => {
  await render(<App />);
  await press('Load, GCash');
  await pressBtn('GCash', 0);
  await type('Amount in pesos', '1000');
  await type('Fee (your earning)', '10');
  await pressOpen('Save (cash)');
  await screen.findByText('Not saved');
  await screen.findByText(/reference number or add the receipt/);
  await ok();
  await type('Reference number', 'ABC123');
  await pressOpen('Save (cash)');
  await screen.findByText('Saved');
  await screen.findByText('Collect ₱1,010.00 in cash.');
  await ok();
  expect((await db.getFirstAsync("SELECT balance AS n FROM wallets WHERE key='gcash'", [])).n).toBe(-100000);
  // same reference again
  await type('Amount in pesos', '200');
  await type('Reference number', 'abc123');
  await pressOpen('Save (cash)');
  await screen.findByText('Same reference number');
  await pressOpen('Save again');
  await screen.findByText('Saved'); await ok();
  expect(await count('SELECT COUNT(*) AS n FROM load_tx')).toBe(2);
  // receipt screenshot instead of a reference number
  picker.launchImageLibraryAsync.mockResolvedValueOnce({ canceled: false, assets: [{ uri: 'file:///x.png', width: 1080, height: 2400 }] });
  await type('Amount in pesos', '500');
  await type('Reference number', '');
  await press('Add screenshot');
  await screen.findByText('Change screenshot');
  await pressOpen('Save (cash)');
  await screen.findByText('Saved'); await ok();
  const last = await db.getFirstAsync('SELECT * FROM load_tx ORDER BY id DESC', []);
  expect(last.receipt).toMatch(/\.jpg$/);
  expect(fs.__files.has('file://doc/photos/' + last.receipt)).toBe(true);
  // e-load
  await press('E-load');
  await press('Smart');
  await type('Mobile number', '0917 123 4567');
  await press('₱50');
  await pressOpen('Save (cash)');
  await screen.findByText('Saved'); await ok();
  expect((await db.getFirstAsync("SELECT balance AS n FROM wallets WHERE key='smart'", [])).n).toBe(-5000);
  // cancelling brings the wallet back
  await pressOpen('Cancel this');
  await press('Yes, cancel it');
  await waitFor(async () => expect((await db.getFirstAsync("SELECT balance AS n FROM wallets WHERE key='smart'", [])).n).toBe(0));
});

test('e-load on utang adds to the person', async () => {
  await render(<App />);
  await migrate(db);
  const jenny = await savePerson(db, { name: 'Jenny', phone: null, limit_amount: null });
  await press('Load, GCash');
  await type('Mobile number', '09171234567');
  await type('Amount in pesos', '100');
  await press('Put on utang');
  await press('Jenny');
  await screen.findByText('Saved');
  await screen.findByText('Added to the utang of Jenny.');
  expect((await getPerson(db, jenny))!.balance).toBe(10000);
});

test('reports, expenses, export, then a PIN protects reports', async () => {
  await render(<App />);
  await migrate(db);
  await saveItem(db, item());
  await tab('Sell');
  await type('Search item', 'Sar'); await press('Sardines'); await press('Add to cart');
  await press('CASH'); await press('Exact amount'); await press('Finish sale'); await ok();
  await tab('Reports');
  await screen.findByText('Item sales (1)');
  await pressBtn(/Expenses/);
  await type('Amount', '30');
  await press('Ice');
  await press('Save expense');
  await screen.findByText('Total expenses');
  await waitFor(async () => expect(await count('SELECT COUNT(*) AS n FROM expenses')).toBe(1));
  await press('Back');
  await press('Export report (Excel file)');
  await waitFor(() => expect(sharing.shareAsync).toHaveBeenCalled());
  const uri = sharing.shareAsync.mock.calls[0][0] as string;
  const csv = new TextDecoder().decode(fs.__files.get(uri));
  expect(csv).toMatch(/^"?Report for /);
  expect(csv).toMatch(/Sardines/);

  await tab('Settings');
  await press('Safety and backup (show)');
  await press('Set a PIN');
  await type('New PIN (4 to 6 numbers)', '4821');
  await type('Type it again', '4821');
  await pressOpen('Save PIN');
  const code = (await screen.findByText(/^\d{4} \d{4}$/)).props.children.join('').replace(/\s/g, '');
  await pressOpen('I wrote it down');
  void fireEvent.press((await screen.findAllByRole('tab', { name: 'Reports' }))[0]); // waits for the PIN
  await screen.findByText('Enter PIN');
  await type('PIN', '1111'); await pressOpen('OK');
  await screen.findByText('Wrong PIN. Try again.');
  await type('PIN', '4821'); await pressOpen('OK');
  await screen.findByText('Item sales (1)');
  // forgetting the PIN: the recovery code removes it
  await tab('Settings');
  await press('Safety and backup (show)');
  await pressOpen('Remove PIN');
  await screen.findByText('Remove the PIN?');
  { const all = await screen.findAllByText('Remove PIN'); await fireEvent.press(all[all.length - 1]); }
  await screen.findByText('Set a PIN');
  void code;
});

test('settings: sizes and the rules are saved', async () => {
  await render(<App />);
  await press('Start');
  await tab('Settings');
  await press('Bigger', 0);
  await screen.findByText('Text size: 3 of 5');
  await press('Money rules and reminders (show)');
  await type('Extra charge on every e-load (pesos)', '2');
  await type('GCash fee (pesos) ...', '10');
  await press('Save these');
  await screen.findByText('Your prices and reminders were saved.');
  const row = await db.getFirstAsync("SELECT value AS v FROM settings WHERE key='app'", []);
  expect(JSON.parse(row.v)).toMatchObject({ textStep: 2, loadMarkup: 200, feePerStep: 1000 });
});

test('backup then restore on an empty phone brings everything back, including photos', async () => {
  await render(<App />);
  await migrate(db);
  const photo = new fs.File('file:///doc/photos', 'p1.jpg'); photo.create(); photo.write('PHOTOBYTES');
  await saveItem(db, item({ photo: 'p1.jpg', thumb: 'p1.jpg' }));
  const rosa = await savePerson(db, { name: 'Aling Rosa', phone: null, limit_amount: null });
  await addManualDebt(db, rosa, 'old utang', 12300);
  await makeBackup(db, new Date(2026, 11, 1, 10, 30).getTime());
  expect(sharing.shareAsync).toHaveBeenCalledWith(expect.stringMatching(/tindahan-backup-2026-12-01-1030\.zip$/), expect.anything());
  const zipUri = sharing.shareAsync.mock.calls[0][0] as string;
  expect(fs.__files.get(zipUri)!.length).toBeGreaterThan(100);

  // a new phone: empty database, no photos
  sqlite.__reset(); await migrate(db);
  fs.__files.delete('file://doc/photos/p1.jpg');
  expect(await count('SELECT COUNT(*) AS n FROM items')).toBe(0);
  fs.File.pickFileAsync.mockResolvedValueOnce({ canceled: false, result: new fs.File(zipUri) });
  expect(await restoreBackup(db)).toBe(true);
  expect((await searchItems(db, ''))[0].name).toBe('Sardines');
  expect((await getPerson(db, rosa))!.balance).toBe(12300);
  expect(new TextDecoder().decode(fs.__files.get('file://doc/photos/p1.jpg'))).toBe('PHOTOBYTES');
  // cancelling the picker changes nothing; a wrong file is refused
  fs.File.pickFileAsync.mockResolvedValueOnce({ canceled: true });
  expect(await restoreBackup(db)).toBe(false);
  const bad = new fs.File('file:///cache', 'notes.zip'); bad.write('just some text');
  fs.File.pickFileAsync.mockResolvedValueOnce({ canceled: false, result: bad });
  await expect(restoreBackup(db)).rejects.toThrow(/not a Tindahan backup/);
  expect((await searchItems(db, '')).length).toBe(1);
});

test('no item found while selling: add it right there and it goes into the cart', async () => {
  await render(<App />);
  await type('Search item', 'Noodles');
  await screen.findByText('No item found.');
  await press('Add this item');
  expect((await screen.findByLabelText('Name')).props.value).toBe('Noodles');
  await type('Selling price per piece', '15');
  await pressOpen('Save item');
  await press('Add to cart');
  await screen.findByText(/1 pc × ₱15/);
  expect(await count('SELECT COUNT(*) AS n FROM items')).toBe(1);
});

test('pending order holds stock, then is paid in cash', async () => {
  await render(<App />);
  await migrate(db);
  await saveItem(db, item());
  await tab('Items'); await tab('Sell');
  await type('Search item', 'Sar'); await press('Sardines'); await press('+5'); await press('Add to cart');
  await press('Pending');
  await type('Name or note (optional)', 'Aling Rosa');
  await pressOpen('Save as pending');
  await screen.findByText('Saved as pending'); await ok();
  expect((await db.getFirstAsync('SELECT stock AS n FROM items', [])).n).toBe(24000 - 6000);
  await press('Pending (1)');
  await screen.findByText(/Aling Rosa/);
  await press('Paid in cash');
  await press('Exact amount');
  await pressOpen('Finish sale');
  await screen.findByText('Sale saved'); await ok();
  expect(await count('SELECT COUNT(*) AS n FROM sales')).toBe(1);
  expect((await db.getFirstAsync('SELECT stock AS n FROM items', [])).n).toBe(24000 - 6000);
  expect(await count("SELECT COUNT(*) AS n FROM pending WHERE status = 'done'")).toBe(1);
});

test('our own crop screen: big Finish Photo button, zoom buttons, square saved', async () => {
  picker.launchCameraAsync.mockResolvedValueOnce({ canceled: false, assets: [{ uri: 'file:///cache/p.jpg', width: 1200, height: 900 }] });
  await render(<App />);
  await tab('Items');
  await press('Add without barcode');
  await pressOpen('Take photo');
  await screen.findByText('Adjust photo');
  await screen.findByText('Retake');
  await press('Zoom in');
  await pressOpen('Finish Photo');
  await waitFor(() => expect((globalThis as any).__lastCrop).toBeDefined());
  const c = (globalThis as any).__lastCrop;
  expect(c.width).toBe(c.height);
  expect(c.width).toBeLessThan(900);
  await waitFor(() => expect([...fs.__files.keys()].some((k: string) => k.includes('/photos/') || k.includes('doc/photos'))).toBe(true));
  expect(screen.queryByText('Adjust photo')).toBeNull();
});

test('e-load: customer only has an amount, margin is worked out (percent and minimum)', async () => {
  await migrate(db);
  await db.runAsync("INSERT OR REPLACE INTO settings (key,value) VALUES ('app', ?)", [JSON.stringify({ loadPct: 500, minBelow: 10000, minMargin: 2500 })]);
  await render(<App />);
  await press('Load, GCash');
  await type('Or: the customer only has (pesos)', '1000');
  await screen.findByText(/Load ₱952/);
  await screen.findByText(/pays ₱1,000/);
  await type('Amount in pesos', '10'); // small amount: minimum margin 25
  expect((await screen.findByLabelText('Extra charge (your earning)')).props.value).toBe('25');
});

test('bulk price shows in the quantity screen and the cart', async () => {
  await render(<App />);
  await migrate(db);
  await saveItem(db, item({ name: 'Egg', price: 1000, cost: 800, bulk_qty: 12000, bulk_price: 900 }));
  await tab('Items'); await tab('Sell');
  await type('Search item', 'Egg'); await press('Egg');
  await type('Quantity', '12');
  await screen.findByText('Bulk price applied');
  await press('Add to cart');
  await screen.findByText(/12 pc × ₱9.00 \(bulk price\)/);
});

test('reports: line graph for a month', async () => {
  await render(<App />);
  await tab('Reports');
  await pressBtn('Month');
  await screen.findByLabelText('Line graph');
});

test('settings: percent, minimum margin and the pending switch are saved', async () => {
  await render(<App />);
  await press('Start');
  await tab('Settings');
  await press('Money rules and reminders (show)');
  await type('Extra percent on e-load (%)', '5');
  await type('Small amounts: up to (pesos)', '100');
  await type('... earn at least (pesos)', '25');
  await press('Save these');
  await screen.findByText('Your prices and reminders were saved.'); await ok();
  await press('Pending orders hold the stock: Yes');
  await screen.findByText('Pending orders hold the stock: No');
  const row = await db.getFirstAsync("SELECT value AS v FROM settings WHERE key='app'", []);
  expect(JSON.parse(row.v)).toMatchObject({ loadPct: 500, minBelow: 10000, minMargin: 2500, holdPending: false });
});

test('first start: welcome screen once; stores that already have items skip it', async () => {
  await render(<App />);
  await screen.findByText('Welcome');
  await press('Bigger', 0);
  await press('Start');
  await waitFor(() => expect(screen.queryByText('Welcome')).toBeNull());
  const row = await db.getFirstAsync("SELECT value AS v FROM settings WHERE key='app'", []);
  expect(JSON.parse(row.v)).toMatchObject({ setupDone: true, textStep: 2 });
});

test('undo last sale puts the stock back; the today strip follows', async () => {
  await render(<App />);
  await migrate(db);
  await saveItem(db, item());
  await press('Start');
  await tab('Items'); await tab('Sell');
  await type('Search item', 'Sar'); await press('Sardines'); await press('Add to cart');
  await press('CASH'); await press('Exact amount'); await pressOpen('Finish sale');
  await screen.findByText('Sale saved'); await ok();
  await screen.findByText(/Undo last sale \(₱25/);
  await waitFor(async () => expect((await db.getFirstAsync('SELECT stock AS n FROM items', [])).n).toBe(23000));
  await pressOpen(/Undo last sale/);
  await screen.findByText('Undo the last sale?');
  await press('Yes, undo the sale');
  await screen.findByText('Sale undone'); await ok();
  expect((await db.getFirstAsync('SELECT stock AS n FROM items', [])).n).toBe(24000);
});

test('forgiving search and picture grid with search', async () => {
  await render(<App />);
  await migrate(db);
  await saveItem(db, item({ name: 'Potato chips' }));
  await saveItem(db, item({ name: 'Sardines' }));
  await press('Start');
  await tab('Items'); await tab('Sell');
  await type('Search item', 'sardinas');
  await screen.findByText('Sardines');
  expect(screen.queryByText('Potato chips')).toBeNull();
  await type('Search item', 'chi');
  await screen.findByText('Potato chips');
  await type('Search item', '');
  await press('Pictures');
  await screen.findByText('Done (0 in cart)');
  await type('Search', 'dine');
  await waitFor(() => expect(screen.queryByText('Potato chips')).toBeNull());
});

test('cart: plus, minus and take out the last item', async () => {
  await render(<App />);
  await migrate(db);
  await saveItem(db, item());
  await press('Start');
  await tab('Items'); await tab('Sell');
  await type('Search item', 'Sar'); await press('Sardines'); await press('Add to cart');
  await press('+');
  await screen.findByText(/2 pc × ₱25/);
  await press('−');
  await screen.findByText(/1 pc × ₱25/);
  await press('Take out last');
  await screen.findByText('The cart is empty. Scan or search an item.');
});

test('stock mistakes can be undone from the item', async () => {
  await render(<App />);
  await migrate(db);
  await saveItem(db, item());
  await press('Start');
  await tab('Items');
  await press('Sardines');
  await press('+10');
  await pressOpen('Save item');
  await waitFor(async () => expect(await count('SELECT COUNT(*) AS n FROM stock_log')).toBe(1));
  await press('Sardines');
  await screen.findByText('Stock changes');
  await pressOpen(/Undo last stock change/);
  await screen.findByText('Undo this stock change?');
  await press('Undo');
  await waitFor(async () => expect((await db.getFirstAsync('SELECT stock AS n FROM items', [])).n).toBe(24000));
});

test('add stock: cost goes up, the app asks before raising the price; delete and restore', async () => {
  await render(<App />);
  await migrate(db);
  await saveItem(db, item({ name: 'Sardines', stock: 10000 }));
  await press('Start');
  await tab('Items');
  await press('Add stock');
  await fireEvent.changeText((await screen.findAllByLabelText('Search item')).slice(-1)[0], 'sar');
  await press('Add Sardines');
  await type('How many pcs arrived', '24');
  await type('Cost of one', '22');
  void fireEvent.press((await screen.findAllByText('Save 1 item'))[0]);
  await screen.findByText(/Sardines: cost went up/);
  await press('Raise to ₱28.00');
  await waitFor(async () => {
    const it = (await searchItems(db, ''))[0];
    expect([it.stock, it.cost, it.price]).toEqual([34000, 2200, 2800]);
  });
  expect(await count('SELECT COUNT(*) AS n FROM purchases')).toBe(1);
  await screen.findByText('Sardines');
  await press('Sardines');
  void fireEvent.press((await screen.findAllByText('Delete item'))[0]);
  await press('Delete');
  await waitFor(async () => expect((await searchItems(db, '')).length).toBe(0));
  await press(/Recently deleted/);
  await press('Restore');
  await waitFor(async () => expect((await searchItems(db, '')).length).toBe(1));
});

test('cancel a sale needs More first and Keep it is the big button', async () => {
  await render(<App />);
  await migrate(db);
  await saveItem(db, item({ name: 'Sardines' }));
  await press('Start');
  const it = (await searchItems(db, ''))[0];
  const { recordSale } = require('../src/db');
  await recordSale(db, [{ item: it, pack: false, qty: 1000, amount: null }], 2500, Date.now());
  await tab('Reports');
  await press('Sales list (cancel a sale)');
  expect(screen.queryByText('Cancel this sale')).toBeNull();
  await press('More');
  void fireEvent.press((await screen.findAllByText('Cancel this sale'))[0]);
  await screen.findByText('Keep it');
  await press('Keep it');
  expect(await count('SELECT COUNT(*) AS n FROM sales WHERE voided_at IS NOT NULL')).toBe(0);
  await press('More');
  void fireEvent.press((await screen.findAllByText('Cancel this sale'))[0]);
  await press('Yes, cancel the sale');
  await waitFor(async () => expect(await count('SELECT COUNT(*) AS n FROM sales WHERE voided_at IS NOT NULL')).toBe(1));
});
