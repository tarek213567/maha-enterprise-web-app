// Versioned, insert-only recovery. Never delete or overwrite an existing row.
export const SNAPSHOT_FORMAT = 'maha-d1-snapshot-v2';
export const MAX_SNAPSHOT_BYTES = 850_000;
const encoder = new TextEncoder();
const tables = [
  ['commodities','id'], ['parties','id'], ['expense_accounts','id'], ['purchases','id'],
  ['sales','id'], ['stock_adjustments','id'], ['party_ledger','id'], ['expenses','id'],
  ['cashbook','id'], ['cashbook_overrides','entry_date'], ['notes','id'], ['recycle_bin','id'],
  ['app_settings','key'], ['settings','key'],
];
const businessSettings = new Set(['org_name','sub_title','contacts','location','dashboard_adjustments','mon_kg_rate','proprietor']);
const settingsTable = (table) => table === 'settings' || table === 'app_settings';
const isBusinessSetting = (key) => businessSettings.has(key) || /^cashbook_opening_\d{4}-\d{2}-\d{2}$/.test(key);
const ident = (value) => {
  if (!/^[A-Za-z_][A-Za-z_0-9]*$/.test(value)) throw new Error('Unsupported snapshot schema');
  return '"' + value + '"';
};
const field = (column) => `json_extract(row.value, '$.${column}')`;
const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

export async function createDatabaseSnapshot(db) {
  const snapshot = { format: SNAPSHOT_FORMAT, exported_at: new Date().toISOString() };
  const reads = tables.map(([table]) => db.prepare(settingsTable(table)
    ? `SELECT key,value FROM ${ident(table)} WHERE key IN (${Array.from(businessSettings, () => '?').join(',')}) OR key GLOB 'cashbook_opening_????-??-??'`
    : `SELECT * FROM ${ident(table)}`));
  const results = await db.batch(reads.map((q, i) => settingsTable(tables[i][0]) ? q.bind(...businessSettings) : q));
  tables.forEach(([table], index) => {
    const rows = results[index].results;
    snapshot[table] = settingsTable(table) ? rows.filter(row => isBusinessSetting(row.key)) : rows;
  });
  return snapshot;
}

export class SnapshotInputError extends Error {}
const invalid = (msg) => { throw new SnapshotInputError(msg); };

export async function recoverDatabaseSnapshot(db, snapshot) {
  if (!isObject(snapshot) || snapshot.format !== SNAPSHOT_FORMAT
      || encoder.encode(JSON.stringify(snapshot)).length > MAX_SNAPSHOT_BYTES) {
    invalid('মাহা ওয়েবের সঠিক JSON স্ন্যাপশট দিন (সর্বোচ্চ ৮৫০ KB)। কোনো ডেটা বদলায়নি।');
  }
  const prepared = [];
  const insertIndexes = [];
  let postKeyRestore = null;
  for (const [table, pk] of tables) {
    if (!Array.isArray(snapshot[table])) invalid('JSON স্ন্যাপশট অসম্পূর্ণ। কোনো ডেটা বদলায়নি।');
    const rows = snapshot[table];
    if (rows.length === 0) continue;

    const { results: schema } = await db.prepare(`PRAGMA table_info(${ident(table)})`).all();
    const supported = new Set(schema.map(column => column.name));
    if (!isObject(rows[0])) invalid('স্ন্যাপশটে সঠিক রেকর্ড নেই।');
    const columns = Object.keys(rows[0]);
    if (!columns.includes(pk) || columns.some(column => !supported.has(column))) {
      invalid('স্ন্যাপশট ও বর্তমান ডাটাবেসের কাঠামো মিলছে না।');
    }
    const required = schema.filter(c => c.notnull && c.dflt_value === null && !c.pk).map(c => c.name);
    if (required.some(column => !columns.includes(column))) invalid('স্ন্যাপশটে প্রয়োজনীয় তথ্য নেই।');
    const seen = new Set();
    for (const row of rows) {
      if (!isObject(row) || Object.keys(row).length !== columns.length ||
          columns.some(c => !Object.hasOwn(row, c) || !(row[c] === null || typeof row[c] === 'string' || Number.isFinite(row[c])))) {
        invalid('স্ন্যাপশটে ভুল রেকর্ড আছে।');
      }
      const key = row[pk];
      const numericId = pk === 'id' && table !== 'recycle_bin';
      if ((numericId ? !Number.isSafeInteger(key) || key <= 0 : typeof key !== 'string' || !key || key.length > 200) ||
          seen.has(key) || (settingsTable(table) && !isBusinessSetting(key))) {
        invalid('স্ন্যাপশটে ভুল, নিষিদ্ধ বা ডুপ্লিকেট শনাক্তকারী আছে।');
      }
      seen.add(key);
    }
    const json = JSON.stringify(rows);
    const target = ident(table);
    const keyColumn = ident(pk);
    const equal = columns.map(c => `existing.${ident(c)} IS ${field(c)}`).join(' AND ');
    const source = columns.map(c => table === 'expenses' && c === 'posting_key' ? 'NULL' : field(c)).join(',');
    // The deliberately invalid JSON expression throws only on a conflict, rolling
    // back the entire D1 batch, including changes from earlier tables.
    prepared.push(db.prepare(`SELECT CASE WHEN EXISTS (
      SELECT 1 FROM json_each(?) row JOIN ${target} existing ON existing.${keyColumn}=${field(pk)}
      WHERE NOT (${equal})
    ) THEN json('maha-snapshot-conflict') ELSE 0 END AS guard`).bind(json));
    insertIndexes.push(prepared.length);
    prepared.push(db.prepare(`INSERT INTO ${target} (${columns.map(ident).join(',')})
      SELECT ${source} FROM json_each(?) row
      WHERE NOT EXISTS (SELECT 1 FROM ${target} existing WHERE existing.${keyColumn}=${field(pk)})`).bind(json));
    if (table === 'expenses' && columns.includes('posting_key') && rows.some(row => row.posting_key !== null)) {
      // Insert the saved cashbook journal as-is. Restoring this marker afterwards
      // avoids the live expense-insert trigger generating a second journal row.
      postKeyRestore = db.prepare(`UPDATE expenses SET posting_key=json_extract(row.value,'$.posting_key')
        FROM json_each(?) row WHERE expenses.id=json_extract(row.value,'$.id') AND posting_key IS NULL
          AND json_extract(row.value,'$.posting_key') IS NOT NULL`).bind(json);
    }
  }
  if (postKeyRestore) prepared.push(postKeyRestore);
  if (prepared.length === 0) return 0;
  prepared.push(db.prepare(`SELECT CASE WHEN EXISTS (
    SELECT 1 FROM expenses e WHERE e.posting_key IS NOT NULL AND NOT EXISTS (
      SELECT 1 FROM cashbook c WHERE c.reference_no='EXPENSE_LEDGER' AND c.reference_id=e.id AND c.category='EXPENSE'
        AND c.entry_date IS e.expense_date AND c.amount IS e.amount AND c.payment_mode IS e.payment_mode
        AND COALESCE(c.sector,'general') IS COALESCE(e.sector,'general')
        AND COALESCE(c.is_deleted,0) IS COALESCE(e.is_deleted,0)
    )
  ) THEN json('maha-snapshot-conflict') ELSE 0 END AS journal_guard`));
  const results = await db.batch(prepared);
  return insertIndexes.reduce((total, index) => total + (results[index].meta?.changes ?? 0), 0);
}
