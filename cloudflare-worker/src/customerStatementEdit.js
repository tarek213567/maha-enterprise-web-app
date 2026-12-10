const active = (alias) => `COALESCE(${alias}.is_deleted, 0) = 0 AND COALESCE(${alias}.is_test_draft, 0) = 0`;
const sector = (alias) => `COALESCE(NULLIF(${alias}.sector, ''), 'mustard')`;
const partyScope = (alias) => `${active(alias)} AND ${alias}.is_active = 1 AND ${alias}.party_type IN ('BUYER','CUSTOMER','BOTH')`;
const has = (value, key) => Object.hasOwn(value, key);
const roundMoney = (value) => Math.round(Number(value) * 100) / 100;
const response = (status, error) => ({ status, body: { success: false, error } });
const unlinked = (alias) => `COALESCE(${alias}.reference_id, 0) = 0 AND COALESCE(TRIM(${alias}.reference_no), '') = ''`;
const receiptLedger = (alias) => `${active(alias)} AND ${unlinked(alias)} AND ${alias}.transaction_type = 'PAYMENT_RECEIVED' AND ${alias}.debit = 0 AND ${alias}.credit > 0`;
const receiptCash = (alias) => `${active(alias)} AND ${unlinked(alias)} AND ${alias}.entry_type = 'INFLOW' AND ${alias}.category = 'DUE_COLLECTION' AND ${alias}.amount > 0`;
const matchKey = (date, val, kind) => JSON.stringify([date, roundMoney(val), kind || 'mustard']);
const mode = (row) => row?.payment_mode === 'CASH' || row?.payment_mode === 'BANK' ? row.payment_mode : null;
const isUnlinked = (r) => !Number(r.reference_id || 0) && !String(r.reference_no || '').trim();
const rowSector = (r) => r.sector || 'mustard';
const isStandalone = (r) => r.transaction_type === 'PAYMENT_RECEIVED' && Number(r.debit) === 0 && Number(r.credit) > 0 && isUnlinked(r);
function groupBy(rows, key) {
  const result = new Map();
  for (const row of rows) {
    const k = key(row);
    if (!result.has(k)) result.set(k, []);
    result.get(k).push(row);
  }
  return result;
}

export function isStatementCustomer(party) {
  return Boolean(party && ['BUYER', 'CUSTOMER', 'BOTH'].includes(party.party_type));
}

/** Enrich a read response without exposing a cashbook record ID or claiming a match for ambiguous receipts. */
export async function enrichStatementEntries(db, party, rows) {
  const isCustomer = isStatementCustomer(party) && Number(party.is_active) === 1 && !Number(party.is_deleted) && !Number(party.is_test_draft);
  if (!isCustomer) return rows;
  const scoped = rows.filter((r) => rowSector(r) === rowSector(party));
  const allRowsInScope = scoped.length === rows.length;
  const credits = scoped.filter(isStandalone);
  const cash = credits.length || scoped.some((r) => r.transaction_type === 'PAYMENT_RECEIVED' && r.reference_no) ? (await db.prepare(`
    SELECT c.entry_date, c.sector, c.amount, c.payment_mode, c.category, c.reference_no
    FROM cashbook c WHERE c.party_id = ? AND ${sector('c')} = ? AND c.entry_type = 'INFLOW'
      AND ${active('c')} AND (c.category = 'SALE_CASH' OR (${receiptCash('c')}))
  `).bind(party.id, rowSector(party)).all()).results || [] : [];
  const ledgerByPayment = groupBy(credits, (r) => matchKey(r.entry_date, r.credit, rowSector(r)));
  const cashByPayment = groupBy(cash.filter((r) => r.category === 'DUE_COLLECTION'), (r) => matchKey(r.entry_date, r.amount, rowSector(r)));
  const saleCash = groupBy(cash.filter((r) => r.category === 'SALE_CASH' && r.reference_no), (r) => r.reference_no);

  return rows.map((row) => {
    const editable = rowSector(row) === rowSector(party);
    const key = matchKey(row.entry_date, row.credit, rowSector(row));
    const matchingCash = cashByPayment.get(key);
    const unique = allRowsInScope && editable && isStandalone(row) && ledgerByPayment.get(key)?.length === 1 && matchingCash?.length === 1;
    const linked = editable && row.transaction_type === 'PAYMENT_RECEIVED' && row.reference_no ? saleCash.get(row.reference_no) : null;
    return {
      ...row,
      statement_can_edit: editable,
      statement_can_edit_receipt: Boolean(unique),
      statement_payment_mode: unique ? mode(matchingCash[0]) : linked?.length === 1 ? mode(linked[0]) : null,
    };
  });
}

function validDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) || Number(value.slice(0, 4)) < 1900) return false;
  const time = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(time.getTime()) && time.toISOString().slice(0, 10) === value;
}

export async function editCustomerStatementEntry(db, partyId, ledgerId, body) {
  if (!body || typeof body !== 'object' || Array.isArray(body) ||
      !Number.isSafeInteger(partyId) || partyId <= 0 || !Number.isSafeInteger(ledgerId) || ledgerId <= 0 ||
      !['mustard', 'maize', 'jute', 'general'].includes(body.sector) ||
      !['description', 'notes', 'entry_date', 'credit'].some((key) => has(body, key)) ||
      Object.keys(body).some((key) => !['sector', 'description', 'notes', 'entry_date', 'credit', 'expected'].includes(key))) {
    return response(400, 'লেজার সম্পাদনার তথ্য সঠিক নয়।');
  }
  if ((has(body, 'description') && (typeof body.description !== 'string' || body.description.length > 1000)) ||
      (has(body, 'notes') && (typeof body.notes !== 'string' || body.notes.length > 1000)) ||
      (has(body, 'entry_date') && !validDate(body.entry_date)) ||
      (has(body, 'credit') && (typeof body.credit !== 'number' || !Number.isFinite(body.credit) || body.credit < 0.01 ||
        body.credit > 1e9 || Math.abs(body.credit - roundMoney(body.credit)) > 1e-7))) {
    return response(400, 'তারিখ, টাকার পরিমাণ বা মন্তব্য সঠিক নয়।');
  }
  const expected = body.expected;
  if (has(body, 'expected') && (!expected || typeof expected !== 'object' || Array.isArray(expected) ||
      Object.keys(expected).length !== 4 || !['entry_date', 'credit', 'description', 'notes'].every((key) => has(expected, key)) ||
      typeof expected.entry_date !== 'string' || expected.entry_date.length > 100 ||
      typeof expected.credit !== 'number' || !Number.isFinite(expected.credit) ||
      typeof expected.description !== 'string' ||
      (expected.notes !== null && typeof expected.notes !== 'string'))) {
    return response(400, 'আগের লেজার রেকর্ডের তথ্য সঠিক নয়।');
  }
  const old = await db.prepare(`
    SELECT l.*, p.current_balance AS party_balance
    FROM party_ledger l JOIN parties p ON p.id = l.party_id
    WHERE l.id = ? AND p.id = ? AND ${partyScope('p')} AND ${active('l')}
      AND ${sector('p')} = ? AND ${sector('l')} = ?
  `).bind(ledgerId, partyId, body.sector, body.sector).first();
  if (!old) return response(404, 'এই খাতায় লেনদেনটি পাওয়া যায়নি।');
  if (expected && (expected.entry_date !== old.entry_date || expected.credit !== Number(old.credit) ||
      expected.description !== old.description || (expected.notes ?? '') !== (old.notes ?? ''))) {
    return response(409, 'আপনি খোলার পর রেকর্ডটি বদলেছে। আবার খুলে চেষ্টা করুন।');
  }

  const description = has(body, 'description') ? body.description.trim() : old.description;
  const notes = has(body, 'notes') ? body.notes.trim() : old.notes;
  const date = has(body, 'entry_date') ? body.entry_date : old.entry_date;
  const credit = has(body, 'credit') ? roundMoney(body.credit) : Number(old.credit);
  const financial = date !== old.entry_date || credit !== Number(old.credit);
  const ledgerGuard = `l.id = ? AND l.party_id = ? AND ${sector('l')} = ? AND ${active('l')}
    AND l.entry_date IS ? AND l.debit IS ? AND l.credit IS ? AND l.description IS ? AND l.notes IS ?`;
  const ledgerValues = [ledgerId, partyId, body.sector, old.entry_date, old.debit, old.credit, old.description, old.notes ?? null];

  if (!financial) {
    const result = await db.prepare(`
      UPDATE party_ledger AS l SET description = ?, notes = ?
      WHERE ${ledgerGuard} AND EXISTS (
        SELECT 1 FROM parties p WHERE p.id = l.party_id AND ${partyScope('p')} AND ${sector('p')} = ?
      )
    `).bind(description, notes ?? null, ...ledgerValues, body.sector).run();
    if (Number(result.meta?.changes) !== 1) return response(409, 'রেকর্ডটি বদলেছে। আবার খুলে চেষ্টা করুন।');
    return { status: 200, body: { success: true } };
  }
  if (!isStandalone(old)) return response(409, 'এই লেনদেনের মূল চালান বা নগদ বইয়ের সংযোগ নিশ্চিত নয়। শুধু বিবরণ ও মন্তব্য বদলানো যাবে।');
  const matchingLedger = `SELECT l.id FROM party_ledger l WHERE l.party_id = ? AND ${sector('l')} = ?
    AND ${receiptLedger('l')} AND l.entry_date = ? AND l.credit = ?`;
  const matchingCash = `SELECT c.id, c.payment_mode FROM cashbook c WHERE c.party_id = ? AND ${sector('c')} = ?
    AND ${receiptCash('c')} AND c.entry_date = ? AND c.amount = ?`;
  const oldMatch = [partyId, body.sector, old.entry_date, old.credit];
  const [ledgersResult, cashResult] = await db.batch([
    db.prepare(`${matchingLedger} LIMIT 2`).bind(...oldMatch),
    db.prepare(`${matchingCash} LIMIT 2`).bind(...oldMatch),
  ]);
  const ledgers = ledgersResult.results || [];
  const cash = cashResult.results || [];
  if (ledgers.length !== 1 || ledgers[0].id !== ledgerId || cash.length !== 1) {
    return response(409, 'একটি নির্দিষ্ট ক্যাশবুক জমা শনাক্ত হয়নি। শুধু বিবরণ ও মন্তব্য বদলানো যাবে।');
  }
  const cashId = cash[0].id;
  const newMatch = [partyId, body.sector, date, credit];
  const delta = roundMoney(Number(old.credit) - credit);

  try {
    await db.batch([
      // D1 batches are atomic. Abort the whole batch if another session changed a matched row or made it ambiguous after the preflight read.
      // The overflow expression is evaluated only on a failed guard (SQLite lazily evaluates CASE).
      db.prepare(`SELECT CASE WHEN
        EXISTS (SELECT 1 FROM party_ledger l WHERE ${ledgerGuard} AND ${receiptLedger('l')})
        AND EXISTS (SELECT 1 FROM parties p WHERE p.id = ? AND ${partyScope('p')} AND ${sector('p')} = ?)
        AND NOT EXISTS (SELECT 1 FROM party_ledger l WHERE l.party_id = ? AND ${active('l')} AND ${sector('l')} <> ?)
        AND (SELECT COUNT(*) FROM (${matchingLedger})) = 1
        AND (SELECT COUNT(*) FROM (${matchingCash})) = 1
        AND ? IN (SELECT id FROM (${matchingCash}))
        AND NOT EXISTS (SELECT 1 FROM (${matchingLedger}) WHERE id <> ?)
        AND NOT EXISTS (SELECT 1 FROM (${matchingCash}) WHERE id <> ?)
        THEN 1 ELSE ABS(-9223372036854775808) END AS valid_edit`)
        .bind(...ledgerValues, partyId, body.sector, partyId, body.sector, ...oldMatch, ...oldMatch, cashId, ...oldMatch, ...newMatch, ledgerId, ...newMatch, cashId),
      db.prepare('UPDATE party_ledger SET entry_date = ?, credit = ?, description = ?, notes = ? WHERE id = ?')
        .bind(date, credit, description, notes ?? null, ledgerId),
      db.prepare('UPDATE cashbook SET entry_date = ?, amount = ? WHERE id = ?').bind(date, credit, cashId),
      db.prepare('UPDATE parties SET current_balance = ROUND(current_balance + ?, 2), updated_at = CURRENT_TIMESTAMP WHERE id = ?')
        .bind(delta, partyId),
      // Anchor the active running balances to the authoritative closing balance, so a migration/opening
      // amount represented both in the party and as a ledger row is never counted twice.
      db.prepare(`WITH ordered AS (
        SELECT l.id, SUM(COALESCE(l.debit, 0) - COALESCE(l.credit, 0)) OVER (
          ORDER BY l.entry_date, l.id ROWS BETWEEN 1 FOLLOWING AND UNBOUNDED FOLLOWING
        ) AS later_delta
        FROM party_ledger l WHERE l.party_id = ? AND ${active('l')}
      )
      UPDATE party_ledger SET running_balance = ROUND(
        (SELECT current_balance FROM parties WHERE id = ?) -
        COALESCE((SELECT later_delta FROM ordered WHERE ordered.id = party_ledger.id), 0), 2
      ) WHERE id IN (SELECT id FROM ordered)`).bind(partyId, partyId),
    ]);
  } catch (error) {
    if (/integer overflow/i.test(String(error?.message || error))) {
      return response(409, 'রেকর্ডটি বদলেছে অথবা একই তারিখে সমপরিমাণ জমা আছে। আবার খুলে চেষ্টা করুন।');
    }
    throw error;
  }
  return { status: 200, body: { success: true } };
}
