import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import worker, { resolveOrCreateParty } from '../cloudflare-worker/src/index.js';
import { generateRoyalExcelBuffer } from '../cloudflare-worker/src/royalExcelBackup.js';
import { createRecycleSnapshot, executeAiAction } from '../cloudflare-worker/src/aiService.js';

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
async function call(path, method = 'GET', payload, expected = 200, pin = mockPin, extraHeaders = {}) {
  const response = await worker.fetch(new Request('https://local-test.invalid/api' + path, {
    method, headers: { 'Content-Type': 'application/json', ...(pin ? { 'x-app-pin': pin } : {}), ...extraHeaders },
    ...(payload !== undefined ? { body: JSON.stringify(payload) } : {}),
  }), { DB }, {});
  const data = await response.json();
  assert.equal(response.status, expected, JSON.stringify({ path, data }));
  return data;
}

await Promise.all([call('/health'), call('/health')]);
assert.equal(d1InitializationProbeCount, 1, 'Concurrent first requests must share one D1 initialization');
sql.prepare("INSERT OR REPLACE INTO settings (key,value) VALUES ('app_pin',?),('gemini_api_key','synthetic-test-fixture'),('telegram_bot_token','synthetic-bot-fixture'),('telegram_chat_id','synthetic-chat-fixture'),('sms_api_key','synthetic-sms-fixture'),('sms_custom_url','https://sms.example.test/send?token=synthetic'),('dashboard_adjustments','[]'),('sub_title','পাইকারি শস্য বাণিজ্য'),('proprietor','Restore Test'),('contacts','01700000000'),('mon_kg_rate','40')").run(mockPin);
sql.prepare("INSERT OR REPLACE INTO app_settings (key,value) VALUES ('telegram_bot_token','synthetic-app-bot-fixture'),('gemini_api_key','synthetic-app-gemini-fixture'),('sms_api_key','synthetic-app-sms-fixture'),('org_name','মাহা এন্টারপ্রাইজ')").run();
await call('/system/settings', 'GET', undefined, 401, '');
await call('/settings/pin', 'POST', { newPin:'0000' }, 403, '');
assert.equal((await call('/auth/verify-pin', 'POST', {pin:mockPin}, 200, '')).valid,true);
assert.equal((await call('/auth/verify-pin', 'POST', {pin:'invalid'}, 200, '')).valid,false);

const verifyIp = '198.51.100.41';
for (let attempt = 0; attempt < 4; attempt += 1) {
  assert.equal((await call('/auth/verify-pin','POST',{pin:'0000'},200,mockPin,{'CF-Connecting-IP':verifyIp})).valid,false);
}
await call('/auth/verify-pin','POST',{pin:'0000'},429,mockPin,{'CF-Connecting-IP':verifyIp});
await call('/auth/verify-pin','POST',{pin:mockPin},429,mockPin,{'CF-Connecting-IP':verifyIp});
assert.equal((await call('/auth/verify-pin','POST',{pin:mockPin},200,mockPin,{'CF-Connecting-IP':'198.51.100.42'})).valid,true);

const protectedIp = '198.51.100.43';
for (let attempt = 0; attempt < 4; attempt += 1) {
  await call('/commodities','GET',undefined,401,'0000',{'CF-Connecting-IP':protectedIp});
}
await call('/commodities','GET',undefined,429,'0000',{'CF-Connecting-IP':protectedIp});

assert.equal((await call('/auth/status','GET',undefined,200,'')).isConfigured,true);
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
const snapshotSettingKeys = new Set([...backup.settings,...backup.app_settings].map(x=>x.key));
for (const key of ['org_name','sub_title','proprietor','contacts','location','mon_kg_rate','dashboard_adjustments']) {
  assert(snapshotSettingKeys.has(key), `Business setting must survive backup: ${key}`);
}
for (const key of ['app_pin','app_security_pin','gemini_api_key','telegram_bot_token','telegram_chat_id','sms_api_key','sms_custom_url']) {
  assert(!snapshotSettingKeys.has(key), `Secret must not be exported in business backup: ${key}`);
}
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
// Recycle-bin restore fixtures: verify sector preservation, inventory math and rollback safety.
const restoreNow = new Date().toISOString();
const restoreExpiry = new Date(Date.now() + 86400000).toISOString();
function insertRestoreParty(id, name, type, sector, balance = 0) {
  sql.prepare(`
    INSERT INTO parties
      (id,name,phone,address,party_type,sector,opening_balance,current_balance,notes,is_active,is_pinned,is_test_draft,is_deleted,deleted_at)
    VALUES (?,?,?,?,?,?,?,?,?,1,0,0,0,NULL)
  `).run(id,name,'','Restore fixture',type,sector,0,balance,'Restore test');
}
function insertRecycleFixture(id, moduleType, payload, amount = 0) {
  sql.prepare(`
    INSERT INTO recycle_bin (id,module_type,module_label,original_id,title,amount,payload_json,deleted_at,expires_at)
    VALUES (?,?,?,?,?,?,?,?,?)
  `).run(id,moduleType,moduleType,id,'Restore fixture: '+id,amount,JSON.stringify(payload),restoreNow,restoreExpiry);
}

// Purchase restore must retain the original sector and weight metadata, restore journals,
// and recalculate WAC using the restored acquisition cost.
insertRestoreParty(9801,'Restore Supplier','SUPPLIER','jute');
sql.prepare('UPDATE commodities SET current_stock_kg=100,current_stock_bags=10,current_wac_per_kg=80,current_wac_per_mon=3200,is_active=1,is_deleted=0 WHERE id=3').run();
sql.prepare(`
  INSERT INTO purchases
    (id,invoice_no,purchase_date,party_id,commodity_id,sector,purchase_scale_kg,billed_maund,actual_weight_kg,
     extra_weight_kg,bags_count,gross_weight_kg,bag_deduction_kg,net_weight_kg,net_weight_mon,rate_per_mon,
     gross_amount,total_landed_cost,cost_per_mon,cost_per_kg,payment_method,paid_amount,due_amount,
     previous_wac_per_kg,new_wac_per_kg,is_test_draft,notes,is_deleted,deleted_at)
  VALUES (9801,'TEST-PUR-RESTORE-9801',?,9801,3,'jute',40,2.5,100,0,2,100,0,100,2.5,4000,
          10000,10000,4000,100,'PARTIAL',4000,6000,80,90,0,'purchase restore fixture',1,?)
`).run(restoreNow.slice(0,10),restoreNow);
sql.prepare(`
  INSERT INTO party_ledger
    (id,entry_date,party_id,sector,transaction_type,reference_id,reference_no,debit,credit,running_balance,is_test_draft,description,is_deleted,deleted_at)
  VALUES (98011,?,9801,'jute','PURCHASE',9801,'TEST-PUR-RESTORE-9801',0,6000,-6000,0,'purchase restore fixture',1,?)
`).run(restoreNow.slice(0,10),restoreNow);
sql.prepare(`
  INSERT INTO cashbook
    (id,entry_date,sector,entry_type,category,amount,payment_mode,reference_id,reference_no,party_id,is_test_draft,description,is_deleted,deleted_at)
  VALUES (98011,?,'jute','OUTFLOW','PURCHASE',4000,'CASH',9801,'TEST-PUR-RESTORE-9801',9801,0,'purchase restore fixture',1,?)
`).run(restoreNow.slice(0,10),restoreNow);
const purchaseSnapshot = sql.prepare('SELECT * FROM purchases WHERE id=9801').get();
const purchaseLedgerSnapshot = sql.prepare('SELECT * FROM party_ledger WHERE id=98011').get();
const purchaseCashSnapshot = sql.prepare('SELECT * FROM cashbook WHERE id=98011').get();
insertRecycleFixture('REC-PUR-RESTORE-9801','purchase',{purchase:purchaseSnapshot,ledger:[purchaseLedgerSnapshot],cash:[purchaseCashSnapshot]},10000);
await call('/recycle-bin/restore/REC-PUR-RESTORE-9801','POST');
const restoredPurchase = sql.prepare('SELECT * FROM purchases WHERE id=9801').get();
assert.equal(restoredPurchase.sector,'jute');
assert.equal(restoredPurchase.purchase_scale_kg,40);
assert.equal(restoredPurchase.billed_maund,2.5);
assert.equal(restoredPurchase.actual_weight_kg,100);
assert.equal(restoredPurchase.is_deleted,0);
const restoredJute = sql.prepare('SELECT * FROM commodities WHERE id=3').get();
assert.equal(restoredJute.current_stock_kg,200);
assert.equal(restoredJute.current_stock_bags,12);
assert.equal(restoredJute.current_wac_per_kg,90);
assert.equal(restoredJute.current_wac_per_mon,3600);
assert.equal(sql.prepare('SELECT current_balance FROM parties WHERE id=9801').get().current_balance,-6000);
assert.equal(sql.prepare('SELECT running_balance FROM party_ledger WHERE id=98011').get().running_balance,-6000);
assert.equal(sql.prepare('SELECT sector,is_deleted FROM cashbook WHERE id=98011').get().sector,'jute');
assert.equal(sql.prepare('SELECT is_deleted FROM cashbook WHERE id=98011').get().is_deleted,0);

// Sale restore must preserve transport metadata and sector, recalculate the party ledger,
// and never silently clamp stock below zero.
insertRestoreParty(9802,'Restore Buyer','BUYER','maize');
sql.prepare('UPDATE commodities SET current_stock_kg=500,current_stock_bags=10,current_wac_per_kg=30,current_wac_per_mon=1200,is_active=1,is_deleted=0 WHERE id=2').run();
sql.prepare(`
  INSERT INTO sales
    (id,invoice_no,sale_date,party_id,commodity_id,sector,bags_count,gross_weight_kg,bag_deduction_kg,
     net_weight_kg,net_weight_mon,rate_per_mon,gross_amount,loading_charge,damaged_bag_deduction,
     discount_amount,net_invoice_amount,payment_method,paid_amount,due_amount,previous_due,remaining_due,
     vehicle_no,driver_name,driver_phone,destination,truck_no,transport_info,cogs_amount,realized_profit,
     is_test_draft,notes,is_deleted,deleted_at)
  VALUES (9802,'TEST-SALE-RESTORE-9802',?,9802,2,'maize',2,100,0,100,2.5,6000,15000,0,0,0,15000,
          'PARTIAL',5000,10000,0,10000,'TRK-1','Test Driver','01700000000','Natore','TRK-902',
          'Restored transport information',3000,12000,0,'sale restore fixture',1,?)
`).run(restoreNow.slice(0,10),restoreNow);
sql.prepare(`
  INSERT INTO party_ledger
    (id,entry_date,party_id,sector,transaction_type,reference_id,reference_no,debit,credit,running_balance,is_test_draft,description,is_deleted,deleted_at)
  VALUES (98021,?,9802,'maize','SALE',9802,'TEST-SALE-RESTORE-9802',10000,0,10000,0,'sale restore fixture',1,?)
`).run(restoreNow.slice(0,10),restoreNow);
sql.prepare(`
  INSERT INTO cashbook
    (id,entry_date,sector,entry_type,category,amount,payment_mode,reference_id,reference_no,party_id,is_test_draft,description,is_deleted,deleted_at)
  VALUES (98021,?,'maize','INFLOW','SALE_CASH',5000,'BANK',9802,'TEST-SALE-RESTORE-9802',9802,0,'sale restore fixture',1,?)
`).run(restoreNow.slice(0,10),restoreNow);
const saleSnapshot = sql.prepare('SELECT * FROM sales WHERE id=9802').get();
const saleLedgerSnapshot = sql.prepare('SELECT * FROM party_ledger WHERE id=98021').get();
const saleCashSnapshot = sql.prepare('SELECT * FROM cashbook WHERE id=98021').get();
insertRecycleFixture('REC-SALE-RESTORE-9802','sale',{sales:[saleSnapshot],ledger:[saleLedgerSnapshot],cash:[saleCashSnapshot]},15000);
await call('/recycle-bin/restore/REC-SALE-RESTORE-9802','POST');
const restoredSale = sql.prepare('SELECT * FROM sales WHERE id=9802').get();
assert.equal(restoredSale.sector,'maize');
assert.equal(restoredSale.truck_no,'TRK-902');
assert.equal(restoredSale.transport_info,'Restored transport information');
assert.equal(restoredSale.is_deleted,0);
const restoredMaize = sql.prepare('SELECT * FROM commodities WHERE id=2').get();
assert.equal(restoredMaize.current_stock_kg,400);
assert.equal(restoredMaize.current_stock_bags,8);
assert.equal(sql.prepare('SELECT current_balance FROM parties WHERE id=9802').get().current_balance,10000);
assert.equal(sql.prepare('SELECT running_balance FROM party_ledger WHERE id=98021').get().running_balance,10000);
assert.equal(sql.prepare('SELECT sector,is_deleted FROM cashbook WHERE id=98021').get().sector,'maize');
assert.equal(sql.prepare('SELECT is_deleted FROM cashbook WHERE id=98021').get().is_deleted,0);

// Shrinkage restore must reverse the deletion's stock reversal exactly once.
sql.prepare('UPDATE commodities SET current_stock_kg=210,current_stock_bags=13 WHERE id=3').run();
sql.prepare(`
  INSERT INTO stock_adjustments
    (id,adjustment_date,commodity_id,adjustment_type,lost_weight_kg,lost_weight_mon,lost_bags,wac_at_time,cost_value,reason,is_test_draft,notes,is_deleted,deleted_at)
  VALUES (9803,?,3,'SHRINKAGE',10,0.25,1,90,900,'Restore shrinkage fixture',0,'restore test',1,?)
`).run(restoreNow.slice(0,10),restoreNow);
const shrinkageSnapshot = sql.prepare('SELECT * FROM stock_adjustments WHERE id=9803').get();
insertRecycleFixture('REC-SHRINKAGE-9803','shrinkage',{adjustment:shrinkageSnapshot},900);
await call('/recycle-bin/restore/REC-SHRINKAGE-9803','POST');
assert.equal(sql.prepare('SELECT current_stock_kg FROM commodities WHERE id=3').get().current_stock_kg,200);
assert.equal(sql.prepare('SELECT current_stock_bags FROM commodities WHERE id=3').get().current_stock_bags,12);
assert.equal(sql.prepare('SELECT is_deleted FROM stock_adjustments WHERE id=9803').get().is_deleted,0);

// Cashbook restore must reverse the balance change made by the delete operation.
insertRestoreParty(9804,'Restore Cashbook Buyer','BUYER','mustard',12000);
sql.prepare(`
  INSERT INTO cashbook
    (id,entry_date,sector,entry_type,category,amount,payment_mode,reference_id,reference_no,party_id,is_test_draft,description,is_deleted,deleted_at)
  VALUES (98040,?,'mustard','INFLOW','DUE_COLLECTION',2000,'CASH',9804,'TEST-CASH-RESTORE-9804',9804,0,'cashbook restore fixture',1,?)
`).run(restoreNow.slice(0,10),restoreNow);
const cashbookSnapshot = sql.prepare('SELECT * FROM cashbook WHERE id=98040').get();
insertRecycleFixture('REC-CASH-RESTORE-9804','cashbook',{entry:cashbookSnapshot},2000);
await call('/recycle-bin/restore/REC-CASH-RESTORE-9804','POST');
assert.equal(sql.prepare('SELECT current_balance FROM parties WHERE id=9804').get().current_balance,10000);
assert.equal(sql.prepare('SELECT is_deleted FROM cashbook WHERE id=98040').get().is_deleted,0);

// Insufficient stock, corrupt payloads and unsupported module types must leave the recycle item intact.
insertRestoreParty(9805,'Insufficient Stock Buyer','BUYER','maize');
sql.prepare('UPDATE commodities SET current_stock_kg=50,current_stock_bags=5 WHERE id=2').run();
sql.prepare(`
  INSERT INTO sales
    (id,invoice_no,sale_date,party_id,commodity_id,sector,bags_count,gross_weight_kg,net_weight_kg,net_weight_mon,
     rate_per_mon,gross_amount,net_invoice_amount,payment_method,paid_amount,due_amount,previous_due,remaining_due,
     cogs_amount,realized_profit,is_test_draft,notes,is_deleted,deleted_at)
  VALUES (9805,'TEST-SALE-INSUFFICIENT-9805',?,9805,2,'maize',2,100,100,2.5,2000,5000,5000,'DUE',0,5000,0,5000,3000,2000,0,'insufficient stock fixture',1,?)
`).run(restoreNow.slice(0,10),restoreNow);
const insufficientSale = sql.prepare('SELECT * FROM sales WHERE id=9805').get();
insertRecycleFixture('REC-SALE-INSUFFICIENT-9805','sale',{sales:[insufficientSale],ledger:[],cash:[]},5000);
await call('/recycle-bin/restore/REC-SALE-INSUFFICIENT-9805','POST',undefined,409);
assert.equal(sql.prepare('SELECT current_stock_kg FROM commodities WHERE id=2').get().current_stock_kg,50);
assert.equal(sql.prepare('SELECT is_deleted FROM sales WHERE id=9805').get().is_deleted,1);
assert.equal(sql.prepare("SELECT id FROM recycle_bin WHERE id='REC-SALE-INSUFFICIENT-9805'").get().id,'REC-SALE-INSUFFICIENT-9805');

sql.prepare(`
  INSERT INTO recycle_bin (id,module_type,module_label,original_id,title,amount,payload_json,deleted_at,expires_at)
  VALUES ('REC-BAD-JSON','note','Note','REC-BAD-JSON','Malformed restore fixture',0,'{',?,?)
`).run(restoreNow,restoreExpiry);
await call('/recycle-bin/restore/REC-BAD-JSON','POST',undefined,409);
assert.equal(sql.prepare("SELECT id FROM recycle_bin WHERE id='REC-BAD-JSON'").get().id,'REC-BAD-JSON');
insertRecycleFixture('REC-UNKNOWN-MODULE','unknown',{fixture:true},0);
await call('/recycle-bin/restore/REC-UNKNOWN-MODULE','POST',undefined,409);
assert.equal(sql.prepare("SELECT id FROM recycle_bin WHERE id='REC-UNKNOWN-MODULE'").get().id,'REC-UNKNOWN-MODULE');

// AI actions must not bypass the official financial transaction engine.
const salesCountBeforeAi = sql.prepare('SELECT COUNT(*) AS n FROM sales').get().n;
const blockedAiSale = await executeAiAction(DB, {}, {
  type:'ADD_SALE',
  data:{commodity_id:3,party_id:9802,bags:1,weightMon:1,rate:100,totalAmount:100},
});
assert.equal(blockedAiSale.success,false);
assert.equal(sql.prepare('SELECT COUNT(*) AS n FROM sales').get().n,salesCountBeforeAi);
const blockedAiExpense = await executeAiAction(DB, {}, {type:'ADD_EXPENSE',data:{amount:100,paid_to:'AI test'}});
assert.equal(blockedAiExpense.success,false);
const balanceBeforeAiEdit = sql.prepare('SELECT current_balance FROM parties WHERE id=9801').get().current_balance;
const blockedFinancialEdit = await executeAiAction(DB, {}, {
  type:'UNIVERSAL_DB_MUTATION',table:'parties',filter:{id:9801},data:{current_balance:999999},
});
assert.equal(blockedFinancialEdit.success,false);
assert.equal(sql.prepare('SELECT current_balance FROM parties WHERE id=9801').get().current_balance,balanceBeforeAiEdit);

sql.prepare("INSERT INTO notes (id,title,content,category,is_pinned,is_deleted,deleted_at) VALUES (9806,'Before title','Original note','Test',0,0,NULL)").run();
const safeNoteEdit = await executeAiAction(DB, {}, {
  type:'UNIVERSAL_DB_MUTATION',table:'notes',filter:{id:9806},data:{title:'After title'},
});
assert.equal(safeNoteEdit.success,true);
const noteEditRecycle = sql.prepare("SELECT id FROM recycle_bin WHERE module_type='note_edit' AND original_id='9806' ORDER BY rowid DESC LIMIT 1").get();
assert.ok(noteEditRecycle);
await call('/recycle-bin/restore/'+noteEditRecycle.id,'POST');
assert.equal(sql.prepare('SELECT title FROM notes WHERE id=9806').get().title,'Before title');

const safeNoteDelete = await executeAiAction(DB, {}, {type:'DELETE_RECORD',table:'notes',filter:{id:9806}});
assert.equal(safeNoteDelete.success,true);
assert.equal(sql.prepare('SELECT is_deleted FROM notes WHERE id=9806').get().is_deleted,1);
const noteDeleteRecycle = sql.prepare("SELECT id FROM recycle_bin WHERE module_type='note' AND original_id='9806' ORDER BY rowid DESC LIMIT 1").get();
await call('/recycle-bin/restore/'+noteDeleteRecycle.id,'POST');
assert.equal(sql.prepare('SELECT is_deleted FROM notes WHERE id=9806').get().is_deleted,0);

const originalPartyName = sql.prepare('SELECT name FROM parties WHERE id=9801').get().name;
const safePartyEdit = await executeAiAction(DB, {}, {
  type:'UNIVERSAL_DB_MUTATION',table:'parties',filter:{id:9801},data:{name:'Renamed Supplier'},
});
assert.equal(safePartyEdit.success,true);
const partyEditRecycle = sql.prepare("SELECT id FROM recycle_bin WHERE module_type='party_edit' AND original_id='9801' ORDER BY rowid DESC LIMIT 1").get();
sql.prepare('UPDATE parties SET current_balance=-7777 WHERE id=9801').run();
await call('/recycle-bin/restore/'+partyEditRecycle.id,'POST');
assert.equal(sql.prepare('SELECT name FROM parties WHERE id=9801').get().name,originalPartyName);
assert.equal(sql.prepare('SELECT current_balance FROM parties WHERE id=9801').get().current_balance,-7777);

const originalCommodityName = sql.prepare('SELECT name_en FROM commodities WHERE id=3').get().name_en;
const safeCommodityEdit = await executeAiAction(DB, {}, {
  type:'UNIVERSAL_DB_MUTATION',table:'commodities',filter:{id:3},data:{name_en:'Renamed Jute'},
});
assert.equal(safeCommodityEdit.success,true);
const commodityEditRecycle = sql.prepare("SELECT id FROM recycle_bin WHERE module_type='commodity_edit' AND original_id='3' ORDER BY rowid DESC LIMIT 1").get();
sql.prepare('UPDATE commodities SET current_stock_kg=12345,current_stock_bags=777 WHERE id=3').run();
await call('/recycle-bin/restore/'+commodityEditRecycle.id,'POST');
assert.equal(sql.prepare('SELECT name_en FROM commodities WHERE id=3').get().name_en,originalCommodityName);
assert.equal(sql.prepare('SELECT current_stock_kg FROM commodities WHERE id=3').get().current_stock_kg,12345);
assert.equal(sql.prepare('SELECT current_stock_bags FROM commodities WHERE id=3').get().current_stock_bags,777);

const unsafeCss = await executeAiAction(DB, {}, {
  type:'DYNAMIC_OVERRIDE',data:{overrideType:'HTML',targetKey:'test-override',content:'<script>alert(1)</script>'},
});
assert.equal(unsafeCss.success,false);
const safeCss = await executeAiAction(DB, {}, {
  type:'DYNAMIC_OVERRIDE',data:{overrideType:'CSS_THEME',targetKey:'test-override',content:':root { --brand-color: #123456; }'},
});
assert.equal(safeCss.success,true);
const changedCss = await executeAiAction(DB, {}, {
  type:'DYNAMIC_OVERRIDE',data:{overrideType:'CSS_THEME',targetKey:'test-override',content:':root { --brand-color: #abcdef; }'},
});
assert.equal(changedCss.success,true);
const overrideRecycle = sql.prepare("SELECT id FROM recycle_bin WHERE module_type='AI_OVERRIDE_EDIT' AND original_id LIKE 'ovr_%' ORDER BY rowid DESC LIMIT 1").get();
assert.ok(overrideRecycle);
await call('/recycle-bin/restore/'+overrideRecycle.id,'POST');
assert.equal(sql.prepare("SELECT content FROM AiDynamicOverride WHERE targetKey='test-override'").get().content,':root { --brand-color: #123456; }');

const failingSnapshotDb = {
  prepare() {
    return { bind() { return this; }, async run() { throw new Error('Synthetic recycle snapshot write failure'); } };
  },
};
await assert.rejects(() => createRecycleSnapshot(failingSnapshotDb, {
  module_type:'note',module_label:'Test',original_id:'1',title:'Test',payload:{id:1},
}), /Synthetic recycle snapshot write failure/);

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

console.log('PASS: D1 readiness, PIN/settings security, fail-closed backups, party resolution, sector-safe purchase/sale/shrinkage/cashbook restore, stock guards, snapshot recovery and journal integrity.');
