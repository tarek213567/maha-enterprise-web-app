import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { handleExpenseLedger, initializeExpenseLedger } from '../cloudflare-worker/src/expenseLedger.js';

const sqlite = new DatabaseSync(':memory:');
sqlite.exec(readFileSync(new URL('../cloudflare-worker/schema.sql', import.meta.url), 'utf8'));
// Mirror the existing soft-delete columns added during Worker startup.
for (const table of ['expenses', 'cashbook']) {
  const columns = new Set(sqlite.prepare('PRAGMA table_info(' + table + ')').all().map(column => column.name));
  if (!columns.has('is_deleted')) sqlite.exec('ALTER TABLE ' + table + ' ADD COLUMN is_deleted INTEGER NOT NULL DEFAULT 0');
  if (!columns.has('deleted_at')) sqlite.exec('ALTER TABLE ' + table + ' ADD COLUMN deleted_at TEXT');
}
const db = {
  exec: async statement => sqlite.exec(statement),
  prepare(statement) {
    const bind = (...values) => ({
      bind,
      first: async () => sqlite.prepare(statement).get(...values) ?? null,
      all: async () => ({ results: sqlite.prepare(statement).all(...values) }),
      run: async () => ({ meta: sqlite.prepare(statement).run(...values) }),
    });
    return bind();
  },
};
await initializeExpenseLedger(db);
await initializeExpenseLedger(db);

async function call(path, method = 'GET', payload, expected = 200) {
  const request = new Request('https://local-test.invalid/api' + path, {
    method,
    ...(payload ? {headers: {'Content-Type': 'application/json'}, body: JSON.stringify(payload)} : {}),
  });
  const response = await handleExpenseLedger({
    db, request, url: new URL(request.url),
    sendJson: (data, status = 200) => Response.json(data, {status}),
  });
  const data = await response.json();
  assert.equal(response.status, expected, JSON.stringify(data));
  return data;
}

assert.deepEqual(await call('/expense-accounts'), []);
const form = {expense_date: '2026-12-16', category: 'GADDI', amount: 125.5, paid_to: 'Fixture expense',
  sector: 'jute', payment_mode: 'CASH', notes: 'Synthetic test', account_id: null, posting_key: crypto.randomUUID()};
const first = await call('/expenses','POST',form,201);
assert.equal(first.account_id, null);
assert.equal(first.paid_to, 'Fixture expense');
assert.equal(first.category, 'GADDI');
assert.equal(first.sector, 'jute');
assert.equal((await call('/expenses','POST',form)).id, first.id);
assert.equal((await call('/expenses?sector=jute')).length,1);
assert.equal((await call('/expenses?sector=maize')).length,0);
const postings = sqlite.prepare("SELECT entry_type, amount, sector, payment_mode FROM cashbook WHERE reference_no='EXPENSE_LEDGER'").all().map(row => ({...row}));
assert.deepEqual(postings,[{entry_type:'OUTFLOW',amount:125.5,sector:'jute',payment_mode:'CASH'}]);
assert.deepEqual(await call('/expense-accounts'), []);
const account = await call('/expense-accounts','POST',{name:'Fixture account',category:'RENT',sector:'maize'},201);
await call('/expenses','POST',{...form, account_id:account.id, posting_key:crypto.randomUUID()},400);
const linked = await call('/expenses','POST',{...form, sector:'maize', account_id:account.id,
  amount:50, payment_mode:'BANK', posting_key:crypto.randomUUID()},201);
assert.equal(linked.account_id, account.id);
assert.equal((await call('/expenses?sector=maize'))[0]?.payment_mode,'BANK');
assert.equal(sqlite.prepare('SELECT count(*) AS n FROM cashbook').get().n,2);
console.log('Quick Expense Entry passed: no account required, optional linked account, sector isolation, and one cashbook posting on retry.');
