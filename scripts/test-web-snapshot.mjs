import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import worker, { resolveOrCreateParty } from '../cloudflare-worker/src/index.js';
import { generateRoyalExcelBuffer } from '../cloudflare-worker/src/royalExcelBackup.js';

const sql = new DatabaseSync(':memory:', { enableDoubleQuotedStringLiterals: true, enableForeignKeyConstraints: true });
sql.exec(readFileSync(new URL('../cloudflare-worker/schema.sql', import.meta.url), 'utf8'));
let d1InitializationProbeCount = 0;
const DB = {
  exec: async (statement) => sql.exec(statement),
  prepare(statement) {
    if (statement.includes("SELECT name FROM sqlite_master WHERE type='table' AND name='parties'")) {
      d1InitializationProbeCount += 1;
    }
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
const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Dhaka' }).format(new Date());
async function call(path, method = 'GET', payload, expected = 200, pin = mockPin) {
  const response = await worker.fetch(new Request('https://local-test.invalid/api' + path, {
    method, headers: { 'Content-Type': 'application/json', ...(pin ? { 'x-app-pin': pin } : {}) },
    ...(payload !== undefined ? { body: JSON.stringify(payload) } : {}),
  }), { DB }, {});
  const data = await response.json();
  assert.equal(response.status, expected, JSON.stringify({ path, data }));
  return data;
}

await Promise.all([call('/health'), call('/health')]);
assert.equal(d1InitializationProbeCount, 1, 'Concurrent first requests must share one D1 initialization');
sql.prepare("INSERT OR REPLACE INTO settings (key,value) VALUES ('app_pin',?),('gemini_api_key','synthetic-test-fixture'),('telegram_bot_token','synthetic-bot-fixture'),('telegram_chat_id','synthetic-chat-fixture'),('sms_api_key','synthetic-sms-fixture'),('sms_custom_url','https://sms.example.test/send?token=synthetic'),('dashboard_adjustments','[]')").run(mockPin);
sql.prepare("INSERT OR REPLACE INTO app_settings (key,value) VALUES ('telegram_bot_token','synthetic-app-bot-fixture'),('gemini_api_key','synthetic-app-gemini-fixture'),('org_name','মাহা এন্টারপ্রাইজ')").run();
await call('/system/settings', 'GET', undefined, 401, '');
await call('/settings/pin', 'POST', { newPin:'0000' }, 403, '');
assert.equal((await call('/auth/verify-pin', 'POST', {pin:mockPin}, 200, '')).valid,true);
assert.equal((await call('/auth/verify-pin', 'POST', {pin:'invalid'}, 200, '')).valid,false);
const publicSettings = await call('/system/settings');
for (const secretKey of ['app_pin','app_security_pin','gemini_api_key','telegram_bot_token','telegram_chat_id','sms_api_key','sms_custom_url']) {
  assert.equal(Object.hasOwn(publicSettings, secretKey), false, `General settings must not expose ${secretKey}`);
}
assert.equal(publicSettings.dashboard_adjustments, '[]');
assert.equal(publicSettings.org_name, 'মাহা এন্টারপ্রাইজ');
await call('/system/settings', 'POST', { key:'gemini_api_key', value:'must-not-overwrite' }, 400);
assert.equal(sql.prepare("SELECT value FROM settings WHERE key='gemini_api_key'").get().value, 'synthetic-test-fixture');
await call('/system/settings', 'POST', { key:'theme_mode', value:'obsidian-gold' });
assert.equal(sql.prepare("SELECT value FROM settings WHERE key='theme_mode'").get().value, 'obsidian-gold');
assert.equal(sql.prepare("SELECT value FROM app_settings WHERE key='theme_mode'").get().value, 'obsidian-gold');
await call('/system/backup', 'POST', undefined, 401, '');
const failingPartyDb = {
  prepare() {
    return { bind() { return this; }, async first() { throw new Error('Synthetic D1 party lookup failure'); } };
  },
};
await assert.rejects(
  () => resolveOrCreateParty(failingPartyDb, null, 'Synthetic Supplier', '01711000999', 'SUPPLIER', 0, 'jute'),
  /Synthetic D1 party lookup failure/
);
const mismatchedPartyDb = {
  prepare(statement) {
    return {
      bind() { return this; },
      async first() { return null; },
    };
  },
};
await assert.rejects(
  () => resolveOrCreateParty(mismatchedPartyDb, 987654, 'Wrong Sector Party', '', 'SUPPLIER', 0, 'jute'),
  (error) => error.status === 400
);

const failingBackupDb = {
  prepare() {
    return { async all() { throw new Error('Synthetic D1 backup read failure'); } };
  },
};
await assert.rejects(() => generateRoyalExcelBuffer(failingBackupDb), /Synthetic D1 backup read failure/);

const row = { name:'Test Customer', phone:'', address:'Fixture', sector:'jute', opening_balance:100, current_balance:120, ledgerEntries:[{date:today,debit:20}] };
await call('/parties/import-legacy-excel', 'POST', { mode:'customer', parties:[row,{...row,phone:'invalid'}] }, 400);
assert.equal((await call('/parties?type=BUYER&sector=jute')).some(x=>x.name===row.name),false);
await call('/parties/import-legacy-excel', 'POST', { mode:'customer', parties:[row] }, 201);
assert.equal((await call('/parties/import-legacy-excel', 'POST', { mode:'customer', parties:[{...row,current_balance:999}] })).importedCount,0);
assert.equal((await call('/parties?type=BUYER&sector=jute')).find(x=>x.name===row.name).current_balance,120);

const account = await call('/expense-accounts','POST',{name:'Test Office',category:'GADDI',sector:'general',phone:'',address:''},201);
const other = await call('/expense-accounts','POST',{name:'Test Office',category:'SALARY',sector:'general',phone:'',address:''},201);
const p = {expense_date:today,category:'GADDI',amount:50,sector:'general',payment_mode:'CASH',account_id:account.id,posting_key:crypto.randomUUID()};
const cash = await call('/expenses','POST',p,201);
assert.equal((await call('/expenses','POST',p)).id,cash.id);
const bank=await call('/expenses','POST',{...p,amount:30,payment_mode:'BANK',posting_key:crypto.randomUUID()},201);
assert.equal(bank.category,'GADDI');
assert.equal((await call('/expenses')).filter(x=>x.account_id===other.id).length,0);
await call('/expense-accounts/'+account.id,'DELETE',null,409);
await call('/expenses/'+cash.id,'PUT',{amount:45});
await call('/expenses/'+cash.id,'DELETE');
const bin = await call('/recycle-bin');
const rec=(Array.isArray(bin)?bin:bin.items).find(x=>x.module_type==='expense');
await call('/recycle-bin/restore/'+rec.id,'POST');
const pnl=await call('/reports/pnl?startDate='+today+'&endDate='+today);
assert.equal(pnl.expenses.find(x=>x.category==='GADDI').total_amount,75);
const daily=await call('/cashbook?date='+today);
assert.equal(daily.total_outflow,45); assert.equal(daily.bank_expense,30);

const {backup} = await call('/system/backup','POST');
assert.equal(backup.expenses.length,2);
assert.equal(backup.expense_accounts.length,2);
assert(backup.settings.some(x=>x.key==='dashboard_adjustments'));
assert(![...backup.settings,...backup.app_settings].some(x=>['app_pin','app_security_pin','gemini_api_key'].includes(x.key)));
await call('/system/restore','POST',{backup},401,'');
await call('/system/restore','POST',{filePath:'fake.json'},400);
assert.equal((await call('/system/restore','POST',{backup})).inserted,0);
assert.equal((await call('/expenses')).length,2);

// Remove rows only from this disposable in-memory test database.
sql.prepare("DELETE FROM cashbook WHERE reference_no='EXPENSE_LEDGER' AND reference_id=?").run(cash.id);
sql.prepare('DELETE FROM expenses WHERE id=?').run(cash.id);
const incomplete=structuredClone(backup);
incomplete.cashbook=incomplete.cashbook.filter(x=>x.reference_id!==cash.id);
await call('/system/restore','POST',{backup:incomplete},409);
assert.equal((await call('/expenses')).length,1);
const conflict=structuredClone(backup);
conflict.cashbook.find(x=>x.reference_id===bank.id).amount=999;
await call('/system/restore','POST',{backup:conflict},409);
assert.equal((await call('/expenses')).length,1);
assert.equal((await call('/system/restore','POST',{backup})).inserted,2);
assert.equal((await call('/system/restore','POST',{backup})).inserted,0);
assert.equal((await call('/expenses')).length,2);
const finalDaily=await call('/cashbook?date='+today);
assert.equal(finalDaily.total_outflow,45);
assert.equal(finalDaily.bank_expense,30);
assert.equal(finalDaily.entries.filter(x=>x.reference_no==='EXPENSE_LEDGER').length,2);
const brokenWorker = (await import('../cloudflare-worker/src/index.js?broken-db-fixture')).default;
const brokenDB = { prepare() { throw new Error('Synthetic D1 unavailable'); } };
for (const path of ['/api/health', '/api/commodities']) {
  const response = await brokenWorker.fetch(
    new Request('https://local-test.invalid' + path),
    { DB: brokenDB, ENVIRONMENT: 'production' },
    {}
  );
  assert.equal(response.status, 503, `Production must fail closed when D1 is unavailable: ${path}`);
}

console.log('PASS: protected snapshot export, duplicate/malformed import rejection, correct journals, GADDI reports, restore rollback, missing-row recovery, and replay without duplication.');
