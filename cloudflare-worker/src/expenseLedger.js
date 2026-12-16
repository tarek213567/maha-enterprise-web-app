import { getBstDateString } from './verifiedLedger.js';

export const GADDI = 'GADDI';
export const expenseCategory = (row) => row.category_override || row.category;
const categories = new Set(['RENT', GADDI, 'ELECTRICITY', 'SALARY', 'LABOR', 'FOOD_ENTERTAINMENT', 'TRANSPORT', 'REPAIR', 'TAX_LEGAL', 'MISC']);
const aliases = {
  'গদি খরচ': GADDI, 'Office / Gaddi Expenses': GADDI,
  'আপ্যায়ন':'FOOD_ENTERTAINMENT','চা-নাস্তা':'FOOD_ENTERTAINMENT','নাস্তা':'FOOD_ENTERTAINMENT','খাবার':'FOOD_ENTERTAINMENT',
  'লেবার':'LABOR','লেবার বিল':'LABOR','মজুরি':'LABOR','ভাড়া':'RENT','দোকান ভাড়া':'RENT',
  'বিদ্যুৎ':'ELECTRICITY','বিদ্যুৎ বিল':'ELECTRICITY','বেতন':'SALARY','কর্মচারী বেতন':'SALARY',
  'পরিবহন':'TRANSPORT','গাড়ি ভাড়া':'TRANSPORT','মেরামত':'REPAIR','ট্যাক্স':'TAX_LEGAL','অন্যান্য':'MISC',
};
const sectors = new Set(['jute','maize','mustard','general']);
const REF = 'EXPENSE_LEDGER';
const descriptionSql = `'পরিচালন খরচ: ' || CASE WHEN NEW.category_override = 'GADDI' THEN 'গদি খরচ' ELSE NEW.category END || ' (' || NEW.paid_to || ')'`;

// The deployed expenses.category CHECK predates GADDI. Store the new logical category
// in an additive override so existing D1 tables and every historical row stay intact.
export async function initializeExpenseLedger(db) {
  const { results } = await db.prepare('PRAGMA table_info(expenses)').all();
  for (const [name, type] of [['account_id', 'INTEGER'], ['category_override', 'TEXT'], ['posting_key', 'TEXT']]) {
    if (!results.some(column => column.name === name)) {
      try { await db.exec(`ALTER TABLE expenses ADD COLUMN ${name} ${type};`); }
      catch (error) { if (!/duplicate column name/i.test(error.message)) throw error; }
    }
  }
  await db.prepare(`CREATE TABLE IF NOT EXISTS expense_accounts (
    id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, phone TEXT NOT NULL DEFAULT '',
    address TEXT NOT NULL DEFAULT '', category TEXT NOT NULL, sector TEXT NOT NULL,
    is_deleted INTEGER NOT NULL DEFAULT 0
  )`).run();
  await db.prepare('CREATE INDEX IF NOT EXISTS expense_account_lookup_idx ON expenses(account_id)').run();
  await db.prepare('CREATE UNIQUE INDEX IF NOT EXISTS expense_posting_key_idx ON expenses(posting_key) WHERE posting_key IS NOT NULL').run();
  await db.prepare(`CREATE UNIQUE INDEX IF NOT EXISTS expense_cashbook_ref_idx ON cashbook(reference_id) WHERE reference_no = '${REF}' AND category = 'EXPENSE'`).run();
  await db.prepare(`CREATE TRIGGER IF NOT EXISTS expense_ledger_post_insert
    AFTER INSERT ON expenses WHEN NEW.posting_key IS NOT NULL
    BEGIN
      INSERT INTO cashbook (entry_date, entry_type, category, amount, payment_mode, sector, is_test_draft, description, reference_id, reference_no)
      VALUES (NEW.expense_date, 'OUTFLOW', 'EXPENSE', NEW.amount, NEW.payment_mode, NEW.sector, NEW.is_test_draft,
        ${descriptionSql}, NEW.id, '${REF}');
    END`).run();
  await db.prepare(`CREATE TRIGGER IF NOT EXISTS expense_ledger_post_update
    AFTER UPDATE OF expense_date, category, category_override, amount, paid_to, payment_mode, sector, is_deleted ON expenses
    BEGIN
      UPDATE cashbook SET entry_date = NEW.expense_date, amount = NEW.amount, payment_mode = NEW.payment_mode,
        sector = COALESCE(NEW.sector, 'general'), is_test_draft = NEW.is_test_draft, description = ${descriptionSql},
        is_deleted = COALESCE(NEW.is_deleted, 0), deleted_at = NEW.deleted_at
      WHERE reference_no = '${REF}' AND reference_id = NEW.id AND category = 'EXPENSE';
    END`).run();
}

const text = (v) => typeof v === 'string' ? v.trim() : '';
const normalizedPhone = (v) => text(v).replace(/[০-৯]/g, c => String('০১২৩৪৫৬৭৮৯'.indexOf(c))).replace(/[\s()-]/g, '');
const categoryOf = (c) => Object.hasOwn(aliases, c) ? aliases[c] : c;
const publicExpense = (row) => {
  const { posting_key, category_override, ...expense } = row;
  return { ...expense, category: expenseCategory(row), ...(category_override === GADDI ? { category_name_bn: 'গদি খরচ' } : {}) };
};
const storedCategory = (c) => c === GADDI ? 'MISC' : c;
const categoryOverride = (c) => c === GADDI ? GADDI : null;

async function resolveLegacyPosting(db, old) {
  const linked = await db.prepare("SELECT id FROM cashbook WHERE reference_no = ? AND reference_id = ? AND category = 'EXPENSE'").bind(REF, old.id).first();
  if (linked) return { linked: true };
  if (old.payment_mode === 'BANK') return { linked: false, bank: true };
  const description = `পরিচালন খরচ: ${old.category} (${old.paid_to})`;
  const aiDescription = `পরিচালন খরচ: ${old.paid_to} (${old.category})`;
  const { results: rows } = await db.prepare(`SELECT id FROM cashbook
    WHERE category = 'EXPENSE' AND entry_type = 'OUTFLOW' AND payment_mode = 'CASH' AND reference_id IS NULL
      AND COALESCE(reference_no,'')='' AND COALESCE(is_deleted,0)=0 AND entry_date = ? AND amount = ?
      AND COALESCE(sector,'general')=? AND COALESCE(is_test_draft,0)=?
      AND description IN (?,?) LIMIT 2`).bind(old.expense_date, old.amount, old.sector || 'general', old.is_test_draft || 0, description, aiDescription).all();
  const count = await db.prepare(`SELECT COUNT(*) AS n FROM expenses e WHERE expense_date=? AND amount=? AND category=?
    AND paid_to=? AND payment_mode='CASH' AND COALESCE(sector,'general')=? AND COALESCE(is_deleted,0)=0
    AND COALESCE(is_test_draft,0)=? AND NOT EXISTS (
      SELECT 1 FROM cashbook c WHERE c.reference_no=? AND c.reference_id=e.id AND c.category='EXPENSE')`)
    .bind(old.expense_date, old.amount, old.category, old.paid_to, old.sector || 'general', old.is_test_draft || 0, REF).first();
  return rows.length === 1 && count?.n === 1 ? { legacyId: rows[0].id } : null;
}

export async function handleExpenseLedger({ db, url, request, sendJson, putInRecycleBin, inMemoryStore }) {
  const path = url.pathname;
  const accountsPath = path === '/api/expense-accounts';
  const accountMatch = path.match(/^\/api\/expense-accounts\/(\d+)$/);
  const expenseMatch = path.match(/^\/api\/expenses\/(\d+)$/);
  if (!accountsPath && !accountMatch && !expenseMatch && path !== '/api/expenses') return null;
  const method = request.method;
  const fail = (error, status = 400) => sendJson({ success: false, error }, status);
  const scoped = url.searchParams.get('sector');
  if (scoped && scoped !== 'all' && !sectors.has(scoped)) return fail('সঠিক সেক্টর নির্বাচন করুন।');
  const sectorFilter = scoped && scoped !== 'all'
    ? { sql: " AND COALESCE(sector,'general') IN (?, 'general')", params: [scoped] } : { sql: '', params: [] };
  if (!db) {
    if (method === 'GET' && accountsPath) return sendJson([]);
    if (method === 'GET' && path === '/api/expenses') return sendJson(inMemoryStore.expenses.filter(e => !e.is_deleted && (!sectorFilter.sql || !e.sector || e.sector === 'general' || e.sector === scoped)));
    return fail('খরচ সংরক্ষণের ডাটাবেস সংযুক্ত নেই।', 503);
  }
  if (accountsPath && method === 'GET') {
    const { results } = await db.prepare(`SELECT id,name,phone,address,category,sector FROM expense_accounts WHERE is_deleted=0${sectorFilter.sql} ORDER BY name,id`).bind(...sectorFilter.params).all();
    return sendJson(results);
  }
  if (accountsPath || accountMatch) {
    const id = accountMatch ? Number(accountMatch[1]) : null;
    if (method === 'DELETE' && id) {
      const result = await db.prepare(`UPDATE expense_accounts SET is_deleted=1 WHERE id=? AND is_deleted=0
        AND NOT EXISTS (SELECT 1 FROM expenses WHERE account_id=?)`).bind(id,id).run();
      if (!result.meta?.changes) return fail('খরচের ইতিহাস আছে অথবা হিসাবটি পাওয়া যায়নি। ইতিহাস সরানো হয়নি।', 409);
      return sendJson({success:true});
    }
    if (!(accountsPath && method === 'POST') && !(id && method === 'PUT')) return fail('এই পদ্ধতি সমর্থিত নয়।', 405);
    const body = await request.json().catch(() => ({}));
    const name = text(body.name), phone = normalizedPhone(body.phone), address = text(body.address);
    const category = categoryOf(body.category), sector = body.sector;
    if (!name || name.length > 160 || address.length > 300 || (phone && !/^\+?\d{6,15}$/.test(phone)) || !categories.has(category) || !sectors.has(sector)) return fail('হিসাবের নাম, মোবাইল, ঠিকানা, খাত ও সেক্টর যাচাই করুন।');
    if (id) {
      const result = await db.prepare(`UPDATE expense_accounts SET name=?,phone=?,address=?,category=?,sector=?
        WHERE id=? AND is_deleted=0 AND (sector=? OR NOT EXISTS (SELECT 1 FROM expenses WHERE account_id=?))`).bind(name,phone,address,category,sector,id,sector,id).run();
      if (!result.meta?.changes) return fail('হিসাবটি পাওয়া যায়নি অথবা লেনদেন থাকায় সেক্টর বদলানো যাবে না।', 409);
      return sendJson({ id, name, phone, address, category, sector });
    }
    const row = await db.prepare('INSERT INTO expense_accounts (name,phone,address,category,sector) VALUES (?,?,?,?,?) RETURNING id').bind(name,phone,address,category,sector).first();
    return sendJson({ id:row.id, name, phone, address, category, sector }, 201);
  }
  if (method === 'GET' && path === '/api/expenses') {
    const limit = Math.min(250, Math.max(1, Number.parseInt(url.searchParams.get('limit') || '100', 10) || 100));
    const cursor = Number(url.searchParams.get('before') || 0);
    if (!Number.isSafeInteger(cursor) || cursor < 0) return fail('সঠিক পৃষ্ঠা নির্বাচন করুন।');
    const {results} = await db.prepare(`SELECT * FROM expenses WHERE COALESCE(is_deleted,0)=0${sectorFilter.sql}${cursor ? ' AND id < ?' : ''} ORDER BY id DESC LIMIT ?`)
      .bind(...sectorFilter.params, ...(cursor ? [cursor] : []), limit).all();
    return sendJson(results.map(publicExpense));
  }
  const id = expenseMatch ? Number(expenseMatch[1]) : (method === 'DELETE' ? Number(url.searchParams.get('id')) : null);
  const deleting = method === 'DELETE' || Boolean(expenseMatch && method === 'POST');
  const editing = method === 'PUT' && !!expenseMatch;
  if (!deleting && !editing && !(method === 'POST' && path === '/api/expenses')) return fail('এই পদ্ধতি সমর্থিত নয়।', 405);
  const old = id ? await db.prepare('SELECT * FROM expenses WHERE id=? AND COALESCE(is_deleted,0)=0').bind(id).first() : null;
  if ((editing || deleting) && !old) return fail('খরচটি পাওয়া যায়নি।', 404);
  if (deleting) {
    const posting = await resolveLegacyPosting(db, old);
    if (!posting) return fail('পুরনো ক্যাশবুক এন্ট্রি নিশ্চিতভাবে শনাক্ত করা যায়নি। হিসাব সুরক্ষার জন্য খরচ মোছা হয়নি।', 409);
    await putInRecycleBin(db, {module_type:'expense',module_label:'পরিচালন খরচ',original_id:id,title:`${old.paid_to} (${expenseCategory(old)})`,amount:old.amount,sector:old.sector || 'general',payload:{expense:old}});
    const statements = [];
    if (posting.legacyId) statements.push(db.prepare('UPDATE cashbook SET reference_no=?,reference_id=? WHERE id=?').bind(REF,id,posting.legacyId));
    statements.push(db.prepare('UPDATE expenses SET is_deleted=1,deleted_at=CURRENT_TIMESTAMP WHERE id=? AND COALESCE(is_deleted,0)=0').bind(id));
    await db.batch(statements);
    return sendJson({success:true,message:'খরচ রিসাইকেল বিনে পাঠানো হয়েছে।'});
  }

  const body = await request.json().catch(() => ({}));
  const category = categoryOf(body.category ?? (old ? expenseCategory(old) : 'MISC'));
  const expenseDate = text(body.expense_date ?? old?.expense_date ?? getBstDateString());
  const date = new Date(expenseDate + 'T00:00:00Z');
  const amount = Math.round(Number(body.amount ?? old?.amount) * 100) / 100;
  const mode = body.payment_mode ?? old?.payment_mode ?? 'CASH';
  const sector = body.sector ?? old?.sector ?? 'general';
  const accountId = body.account_id === undefined ? old?.account_id ?? null : body.account_id;
  const notes = text(body.notes ?? old?.notes);
  if (!categories.has(category) || !/^\d{4}-\d{2}-\d{2}$/.test(expenseDate) || !Number.isFinite(date.getTime())
      || date.toISOString().slice(0,10) !== expenseDate || !Number.isFinite(amount) || amount <= 0 || !['CASH','BANK'].includes(mode)
      || !sectors.has(sector) || (accountId !== null && (!Number.isSafeInteger(accountId) || accountId <= 0)) || notes.length > 3000) {
    return fail('তারিখ, খাত, সেক্টর, পেমেন্ট পদ্ধতি ও টাকার পরিমাণ যাচাই করুন।');
  }
  const account = accountId === null ? null : await db.prepare('SELECT * FROM expense_accounts WHERE id=? AND is_deleted=0').bind(accountId).first();
  if (accountId !== null && (!account || account.sector !== sector)) return fail('একই সেক্টরের সচল খরচের হিসাব নির্বাচন করুন।');
  const paidTo = text(body.paid_to ?? old?.paid_to) || account?.name || 'অন্যান্য';
  if (paidTo.length > 160) return fail('প্রাপকের নাম অতিরিক্ত দীর্ঘ।');
  const accountGuard = ' (? IS NULL OR EXISTS (SELECT 1 FROM expense_accounts WHERE id=? AND is_deleted=0 AND sector=?))';
  if (!old) {
    const suppliedKey = text(body.posting_key);
    if (suppliedKey && !/^[0-9a-f-]{36}$/i.test(suppliedKey)) return fail('খরচ এন্ট্রির শনাক্তকারী সঠিক নয়।');
    const key = suppliedKey || crypto.randomUUID();
    const inserted = await db.prepare(`INSERT INTO expenses (expense_date,category,category_override,amount,paid_to,payment_mode,sector,is_test_draft,notes,account_id,posting_key)
      SELECT ?,?,?,?,?,?,?,?,?,?,? WHERE ${accountGuard} ON CONFLICT DO NOTHING RETURNING *`)
      .bind(expenseDate,storedCategory(category),categoryOverride(category),amount,paidTo,mode,sector,body.is_test_draft?1:0,notes,accountId,key,accountId,accountId,sector).first();
    const row = inserted || await db.prepare('SELECT * FROM expenses WHERE posting_key=? AND COALESCE(is_deleted,0)=0').bind(key).first();
    return row ? sendJson(publicExpense(row), inserted ? 201 : 200) : fail('খরচ সংরক্ষণ করা যায়নি। হিসাবটি যাচাই করুন।', 409);
  }

  // Linking old history alone never touches cashbook or changes a historical payee.
  const ledgerChanged = expenseDate !== old.expense_date || category !== expenseCategory(old) || amount !== old.amount
    || paidTo !== old.paid_to || mode !== old.payment_mode || sector !== (old.sector || 'general');
  if (!ledgerChanged) {
    const row = await db.prepare(`UPDATE expenses SET account_id=?, notes=? WHERE id=? AND COALESCE(is_deleted,0)=0 AND ${accountGuard} RETURNING *`)
      .bind(accountId,notes,id,accountId,accountId,sector).first();
    return row ? sendJson(publicExpense(row)) : fail('খরচ বা হিসাবটি পাওয়া যায়নি।',409);
  }
  const posting = await resolveLegacyPosting(db, old);
  if (!posting) return fail('পুরনো ক্যাশবুক এন্ট্রি নিশ্চিতভাবে শনাক্ত করা যায়নি। টাকার হিসাব পরিবর্তন করা হয়নি।', 409);
  const statements = [db.prepare(`UPDATE expenses SET expense_date=?,category=?,category_override=?,amount=?,paid_to=?,payment_mode=?,sector=?,notes=?,account_id=?
    WHERE id=? AND COALESCE(is_deleted,0)=0 AND ${accountGuard} RETURNING *`)
    .bind(expenseDate,storedCategory(category),categoryOverride(category),amount,paidTo,mode,sector,notes,accountId,id,accountId,accountId,sector)];
  if (posting.legacyId) {
    statements.push(db.prepare(`UPDATE cashbook SET reference_no=?,reference_id=?,entry_date=?,amount=?,payment_mode=?,sector=?,description=? WHERE id=? AND changes()=1`)
      .bind(REF,id,expenseDate,amount,mode,sector,`পরিচালন খরচ: ${category===GADDI?'গদি খরচ':category} (${paidTo})`,posting.legacyId));
  } else if (posting.bank) {
    statements.push(db.prepare(`INSERT INTO cashbook (entry_date,entry_type,category,amount,payment_mode,sector,is_test_draft,description,reference_id,reference_no)
      SELECT ?, 'OUTFLOW', 'EXPENSE', ?,?,?,?,?,?,? WHERE changes()=1 ON CONFLICT DO NOTHING`)
      .bind(expenseDate,amount,mode,sector,old.is_test_draft || 0,`পরিচালন খরচ: ${category===GADDI?'গদি খরচ':category} (${paidTo})`,id,REF));
  }
  const [updated] = await db.batch(statements);
  return updated?.results?.[0] ? sendJson(publicExpense(updated.results[0])) : fail('খরচ বা হিসাবটি পাওয়া যায়নি।',409);
}
