const sectors = new Map([
  ['jute', 'jute'], ['পাট', 'jute'],
  ['maize', 'maize'], ['ভুট্টা', 'maize'],
  ['mustard', 'mustard'], ['সরিষা', 'mustard'],
]);

const cleanText = (value) => typeof value === 'string' ? value.trim() : '';
const money = (value) => {
  if (typeof value !== 'number' || !Number.isFinite(value) || Math.abs(value) > 1e12) throw new Error('সঠিক টাকার অঙ্ক দিন।');
  return Math.round(value * 100);
};
const isDate = (value) => /^\d{4}-\d{2}-\d{2}$/.test(value)
  && Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value;

function normalizePhone(value) {
  if (!value) return '';
  const digits = cleanText(value).replace(/[০-৯]/g, (d) => String('০১২৩৪৫৬৭৮৯'.indexOf(d))).replace(/[\s()-]/g, '');
  const normalized = /^(?:\+?88)01[3-9]\d{8}$/.test(digits) ? digits.slice(-11)
    : /^1[3-9]\d{8}$/.test(digits) ? '0' + digits : digits;
  if (!/^01[3-9]\d{8}$/.test(normalized)) throw new Error('সঠিক মোবাইল নম্বর দিন।');
  return normalized;
}

export function prepareCustomers(rows, today = new Date().toISOString().slice(0, 10)) {
  const batch = [];
  for (let index = 0; index < rows.length; index++) {
    try {
      const row = rows[index];
      const name = cleanText(row.name).replace(/\s+/g, ' ');
      if (name.length < 2 || name.length > 180 || !/\p{L}/u.test(name)) throw new Error('সঠিক গ্রাহকের নাম দিন।');
      const phone = normalizePhone(row.phone);
      const address = cleanText(row.address);
      if (address.length > 500) throw new Error('ঠিকানা ৫০০ অক্ষরের মধ্যে দিন।');
      const sector = sectors.get(cleanText(row.sector ?? 'mustard').toLowerCase());
      if (!sector) throw new Error('সেক্টর পাট, ভুট্টা বা সরিষা হতে হবে।');
      if ((row.party_type ?? row.partyType ?? 'BUYER') !== 'BUYER') throw new Error('এই ইমপোর্ট শুধু গ্রাহকের জন্য।');
      const close = money(row.current_balance ?? row.opening_balance ?? row.currentDue ?? row.openingDue ?? 0);
      const openingInput = money(row.opening_balance ?? row.openingDue ?? close / 100);
      const source = row.ledgerEntries ?? [];
      if (!Array.isArray(source)) throw new Error('লেনদেনের তালিকাটি সঠিক নয়।');
      const detail = source.map((entry) => {
        const date = cleanText(entry.date);
        if (!isDate(date)) throw new Error('লেনদেনের তারিখ সঠিক নয়।');
        const debit = money(entry.debit ?? 0);
        const credit = money(entry.credit ?? 0);
        if (debit < 0 || credit < 0 || (debit && credit)) throw new Error('লেনদেনের জমা বা খরচ সঠিক নয়।');
        return { date, debit, credit, type: debit ? 'SALE' : 'PAYMENT_RECEIVED', referenceNo: 'EXC-IMP',
          description: cleanText(entry.description).slice(0, 1000) || 'এক্সেল খতিয়ান হতে ইমপোর্ট',
          note: cleanText(entry.reference).slice(0, 500) };
      }).filter((entry) => entry.debit || entry.credit).sort((a, b) => a.date.localeCompare(b.date));
      const opening = detail.length ? close - detail.reduce((sum, row) => sum + row.debit - row.credit, 0) : openingInput;
      const firstDate = detail[0]?.date || today;
      const entries = [];
      if (opening !== 0) entries.push({ date: firstDate, debit: Math.max(0, opening), credit: Math.max(0, -opening), type: 'OPENING', referenceNo: 'OPN-001',
        description: 'প্রারম্ভিক জের (এক্সেল ইমপোর্ট)', note: '' });
      entries.push(...detail);
      if (detail.length === 0 && close !== opening) {
        const adjustment = close - opening;
        entries.push({ date: today, debit: Math.max(0, adjustment), credit: Math.max(0, -adjustment), type: 'ADJUSTMENT', referenceNo: 'EXC-IMP',
          description: 'প্রারম্ভিক ও বর্তমান জেরের পার্থক্য (এক্সেল ইমপোর্ট)', note: '' });
      }
      let balance = 0;
      batch.push({
        name, phone, address, sector, opening: opening / 100, closing: close / 100,
        notes: cleanText(row.notes).slice(0, 1000) || 'পুরনো এক্সেল হতে ইমপোর্ট',
        entries: entries.map((entry) => {
          balance += entry.debit - entry.credit;
          if (!Number.isSafeInteger(balance)) throw new Error('জের অনুমোদিত সীমার বাইরে।');
          return { ...entry, debit: entry.debit / 100, credit: entry.credit / 100, running: balance / 100 };
        }),
      });
    } catch (error) {
      throw new Error(`সারি ${index + 1}: ${error.message}`);
    }
  }
  return batch;
}

const nameKey = (column) => `REPLACE(LOWER(TRIM(${column})), ' ', '')`;
function phoneKey(column) {
  let expression = `TRIM(COALESCE(${column}, ''))`;
  for (const char of [' ', '-', '(', ')', '+']) expression = `REPLACE(${expression}, '${char}', '')`;
  for (const [index, digit] of [...'০১২৩৪৫৬৭৮৯'].entries()) expression = `REPLACE(${expression}, '${digit}', '${index}')`;
  const key = `CASE WHEN LENGTH(${expression}) = 10 THEN '0' || ${expression} ELSE SUBSTR(${expression}, -11) END`;
  return key;
}

// A D1 batch is atomic. The random, transaction-local marker joins exclusively to
// new parties; it is replaced by the real notes before the transaction becomes visible.
export async function saveCustomerImport(db, rows) {
  const marker = 'customer-excel:' + crypto.randomUUID() + ':';
  const encoded = JSON.stringify(rows);
  if (new TextEncoder().encode(encoded).length > 512_000) throw new Error('ফাইলটি বড়। কম সারি নির্বাচন করে কয়েক ভাগে ইমপোর্ট করুন।');
  const write = db.prepare(`
    WITH incoming AS (
      SELECT CAST(key AS INTEGER) AS idx, value AS row, json_extract(value, '$.name') AS name,
        json_extract(value, '$.phone') AS phone, json_extract(value, '$.sector') AS sector
      FROM json_each(?1)
    )
    INSERT INTO parties (name, phone, address, party_type, sector, opening_balance, current_balance, notes, is_active, is_deleted)
    SELECT i.name, i.phone, json_extract(i.row, '$.address'), 'BUYER', i.sector,
      json_extract(i.row, '$.opening'), json_extract(i.row, '$.closing'), ?2 || i.idx, 1, 0
    FROM incoming i
    WHERE NOT EXISTS (
      SELECT 1 FROM parties p WHERE p.party_type IN ('BUYER', 'CUSTOMER', 'BOTH') AND COALESCE(NULLIF(p.sector, ''), 'mustard') = i.sector
      AND (${nameKey('p.name')} = ${nameKey('i.name')} OR (i.phone <> '' AND ${phoneKey('p.phone')} = i.phone))
    )
    AND NOT EXISTS (
      SELECT 1 FROM incoming prior WHERE prior.idx < i.idx AND prior.sector = i.sector
      AND (${nameKey('prior.name')} = ${nameKey('i.name')} OR (i.phone <> '' AND prior.phone = i.phone))
    )
  `).bind(encoded, marker);
  const history = db.prepare(`
    INSERT INTO party_ledger
      (party_id, sector, entry_date, transaction_type, reference_no, debit, credit, running_balance, description, notes)
    SELECT p.id, p.sector, json_extract(e.value, '$.date'), json_extract(e.value, '$.type'),
      json_extract(e.value, '$.referenceNo'), json_extract(e.value, '$.debit'), json_extract(e.value, '$.credit'),
      json_extract(e.value, '$.running'), json_extract(e.value, '$.description'), json_extract(e.value, '$.note')
    FROM json_each(?1) AS i
    JOIN parties p ON p.notes = ?2 || i.key
    JOIN json_each(i.value, '$.entries') AS e
    ORDER BY p.id, CAST(e.key AS INTEGER)
  `).bind(encoded, marker);
  const notes = db.prepare(`
    UPDATE parties AS p SET notes = json_extract(i.value, '$.notes')
    FROM json_each(?1) AS i WHERE p.notes = ?2 || i.key
  `).bind(encoded, marker);
  const [accounts, entries] = await db.batch([write, history, notes]);
  return { importedCount: accounts.meta.changes, totalEntriesCount: entries.meta.changes };
}
