import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import worker from '../cloudflare-worker/src/index.js';

const sql = new DatabaseSync(':memory:', { enableDoubleQuotedStringLiterals: true, enableForeignKeyConstraints: true });
sql.exec(readFileSync(new URL('../cloudflare-worker/schema.sql', import.meta.url), 'utf8'));
const DB = {
  exec: async (statement) => sql.exec(statement),
  prepare(statement) {
    function wrap(values) {
      return {
        bind: (...args) => wrap(args),
        first: async () => sql.prepare(statement).get(...values) ?? null,
        all: async () => ({ results: sql.prepare(statement).all(...values) }),
        run: async () => {
          const { changes, lastInsertRowid } = sql.prepare(statement).run(...values);
          return { meta: { changes, last_row_id: lastInsertRowid } };
        },
        async batchResult() {
          return sql.prepare(statement).columns().length ? this.all() : this.run();
        },
      };
    }
    return wrap([]);
  },
  async batch(statements) {
    sql.exec('BEGIN');
    try {
      const result = [];
      for (const statement of statements) result.push(await statement.batchResult());
      sql.exec('COMMIT');
      return result;
    } catch (error) {
      sql.exec('ROLLBACK');
      throw error;
    }
  },
};
const mockPin = String(1000 + (crypto.getRandomValues(new Uint32Array(1))[0] % 9000));
async function call(path, method = 'GET', payload, expected = 200, pin = mockPin) {
  const response = await worker.fetch(new Request('https://local-test.invalid/api' + path, {
    method, headers: { 'Content-Type': 'application/json', ...(pin ? { 'x-app-pin': pin } : {}) },
    ...(payload !== undefined ? { body: JSON.stringify(payload) } : {}),
  }), { DB }, {});
  const data = await response.json();
  assert.equal(response.status, expected, JSON.stringify({ path, data }));
  return data;
}

await call('/health');
sql.prepare("INSERT OR REPLACE INTO settings (key,value) VALUES ('app_pin',?)").run(mockPin);
sql.exec(`
  INSERT INTO parties (id,name,address,party_type,sector,opening_balance,current_balance,is_active) VALUES
    (701,'Fixture A','','BUYER','mustard',100,225,1), (702,'Fixture B','','BUYER','jute',0,0,1),
    (703,'Fixture Supplier','','SUPPLIER','mustard',0,-20,1);
  INSERT INTO party_ledger (id,entry_date,party_id,sector,transaction_type,reference_no,debit,credit,running_balance,description,is_deleted,is_test_draft)
  VALUES
    (7010,'2026-01-01',701,'mustard','OPENING','OPN-001',100,0,100,'opening',0,0),
    (7011,'2026-01-02',701,'mustard','SALE','SYNTH-1',225,0,325,'sale',0,0),
    (7012,'2026-01-03',701,'mustard','PAYMENT_RECEIVED','SYNTH-1',0,30,295,'sale deposit',0,0),
    (7013,'2026-01-04',701,'mustard','PAYMENT_RECEIVED',NULL,0,70,225,'due collection',0,0),
    (7014,'2026-01-05',701,'mustard','PAYMENT_RECEIVED',NULL,0,9000,12345,'deleted',1,0),
    (7015,'2026-01-05',701,'mustard','PAYMENT_RECEIVED',NULL,0,8000,23456,'draft',0,1),
    (7016,'2026-01-06',701,'mustard','PAYMENT_RECEIVED',NULL,0,13,212,'uncertain',0,0),
    (7021,'2026-01-01',702,'jute','PAYMENT_RECEIVED',NULL,0,12,0,'other party',0,0),
    (7031,'2026-01-01',703,'mustard','ADJUSTMENT',NULL,0,20,-20,'not a customer',0,0);
  INSERT INTO cashbook (id,entry_date,sector,entry_type,category,amount,payment_mode,party_id,reference_no,description,is_deleted,is_test_draft)
  VALUES (7011,'2026-01-03','mustard','INFLOW','SALE_CASH',30,'CASH',701,'SYNTH-1','sale cash',0,0),
         (7012,'2026-01-04','mustard','INFLOW','DUE_COLLECTION',70,'BANK',701,NULL,'due collection',0,0),
         (7013,'2026-01-04','mustard','INFLOW','DUE_COLLECTION',70,'CASH',701,NULL,'deleted',1,0),
         (7014,'2026-01-04','mustard','INFLOW','DUE_COLLECTION',70,'CASH',701,NULL,'draft',0,1),
         (7015,'2026-01-06','mustard','INFLOW','DUE_COLLECTION',13,'CASH',701,NULL,'possible duplicate',0,0),
         (7016,'2026-01-06','mustard','INFLOW','DUE_COLLECTION',13,'BANK',701,NULL,'possible duplicate',0,0);
`);
const edit = (id, fields, status=200, pin=mockPin, owner=701) =>
  call(`/parties/${owner}/statement/entries/${id}`, 'PUT', { sector:'mustard', ...fields }, status, pin);
const value = (table, col, id) => sql.prepare(`SELECT ${col} AS val FROM ${table} WHERE id=?`).get(id)?.val;
await edit(7013,{credit:80},401,'');
await edit(7013,{credit:80},401,'wrong');
await edit(7013,{credit:80,sector:'jute'},404);
await edit(7021,{notes:'bad scope'},404);
await edit(7031,{notes:'not a customer'},404,mockPin,703);
await edit(7013,{entry_date:'2026-02-30'},400);
await edit(7013,{credit:1.123},400);
await edit(7013,{debit:300},400);
await edit(7013,{credit:0},400);
await edit(7014,{notes:'deleted'},404);
await edit(7015,{notes:'draft'},404);
await edit(7012,{credit:40},409);
await edit(7016,{credit:14},409);
await edit(7013,{credit:13,entry_date:'2026-01-06'},409);
assert.equal(value('party_ledger','credit',7013),70,'a conflict cannot update ledger');
assert.equal(value('cashbook','amount',7012),70,'a conflict cannot update cashbook');
assert.equal(value('parties','current_balance',701),225,'a conflict cannot update party');
const publicStatement = await call('/parties/701/statement', 'GET', undefined, 200, '');
assert.equal(publicStatement.ledger.find(r=>r.id===7013).statement_payment_mode,undefined,'new payment-mode metadata requires PIN');
let statement = await call('/parties/701/statement');
assert.equal(statement.ledger.some(r=>r.id===7014 || r.id===7015), false);
assert.equal(statement.ledger.find(r=>r.id===7013).statement_can_edit_receipt,true);
assert.equal(statement.ledger.find(r=>r.id===7013).statement_payment_mode,'BANK');
assert.equal(statement.ledger.find(r=>r.id===7012).statement_payment_mode,'CASH');
assert.equal(statement.ledger.find(r=>r.id===7016).statement_can_edit_receipt,false);

const seenSale = {entry_date:'2026-01-03',credit:30,description:'sale deposit',notes:''};
await edit(7012,{description:'invalid expected',expected:{entry_date:seenSale.entry_date}},400);
await edit(7012,{description:'updated sale ledger label',notes:'notes only',expected:seenSale});
await edit(7012,{description:'stale save',notes:'bad',expected:seenSale},409);
assert.equal(value('party_ledger','notes',7012),'notes only','stale UI did not overwrite current note');
assert.equal(value('party_ledger','description',7012),'updated sale ledger label');
assert.equal(value('party_ledger','running_balance',7012),295,'metadata does not replay balances');
assert.equal(value('parties','current_balance',701),225);
assert.equal(value('cashbook','amount',7011),30);

await edit(7013,{entry_date:'2026-01-05',credit:80,notes:'revised standalone collection'});
assert.equal(value('party_ledger','entry_date',7013),'2026-01-05');
assert.equal(value('cashbook','entry_date',7012),'2026-01-05');
assert.equal(value('party_ledger','credit',7013),80);
assert.equal(value('cashbook','amount',7012),80);
assert.equal(value('cashbook','payment_mode',7012),'BANK');
assert.equal(value('parties','current_balance',701),215,'only the receipt delta changed authoritative amount');
assert.equal(value('parties','opening_balance',701),100);
assert.equal(value('party_ledger','running_balance',7016),215,'the final active ledger balance matches the party');
assert.equal(value('party_ledger','running_balance',7015),23456,'test draft was not changed');
assert.equal(value('party_ledger','running_balance',7014),12345,'deleted row was not changed');
assert.equal(value('cashbook','amount',7013),70,'deleted cash was not changed');
assert.equal(value('cashbook','amount',7014),70,'draft cash was not changed');

const staleReceipt = {entry_date:'2026-01-04',credit:70,description:'due collection',notes:null};
await edit(7013,{entry_date:'2026-01-02',credit:75,expected:staleReceipt},409);
assert.equal(value('cashbook','amount',7012),80,'stale UI finance edit did not change cash');
await edit(7013,{entry_date:'2026-01-02',expected:{...staleReceipt,entry_date:'2026-01-05',credit:80,notes:'revised standalone collection'}});
assert.equal(value('parties','current_balance',701),215,'moving the date does not change current balance');
assert.equal(value('cashbook','entry_date',7012),'2026-01-02');
assert.equal(value('party_ledger','running_balance',7013),258);
assert.equal(value('party_ledger','running_balance',7012),228);
statement=await call('/parties/701/statement');
assert.equal(statement.netDue,215);
assert.equal(statement.payments.find(r=>r.id===7013).credit,80);
assert.equal(statement.payments.find(r=>r.id===7013).statement_can_edit_receipt,true);

sql.exec(`INSERT INTO party_ledger (id,entry_date,party_id,sector,transaction_type,debit,credit,running_balance,description)
  VALUES(7017,'2026-01-11',701,'jute','ADJUSTMENT',100,0,77,'different sector for same party')`);
statement=await call('/parties/701/statement');
assert.equal(statement.payments.find(r=>r.id===7013).statement_can_edit_receipt,false);
await edit(7013,{credit:90},409);
assert.equal(value('cashbook','amount',7012),80,'cross-sector guard rolled back cashbook change');
assert.equal(value('party_ledger','running_balance',7017),77);
await edit(7017,{notes:'must be same sector'},404);
console.log('Customer statement edit tests passed: PIN, party/sector isolation, note-only entries, atomic receipt date and credit/cashbook/balance, no draft/deleted mutation, conflict safeguards.');
