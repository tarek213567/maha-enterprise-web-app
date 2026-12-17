const RESTORABLE_TABLES = new Set([
  'purchases', 'sales', 'parties', 'commodities', 'cashbook',
  'expenses', 'notes', 'party_ledger', 'stock_adjustments', 'AiDynamicOverride',
]);

function restoreError(message, status = 409) {
  const error = new Error(message);
  error.status = status;
  return error;
}

function asNumber(value, fallback = 0) {
  const number = Number(value);
  return Number.isFinite(number) ? number : fallback;
}

async function tableColumns(db, table, cache) {
  if (!RESTORABLE_TABLES.has(table)) throw restoreError('এই ধরনের রেকর্ড পুনরুদ্ধার করা যায় না।', 400);
  if (cache.has(table)) return cache.get(table);
  const result = await db.prepare('PRAGMA table_info("' + table + '")').all();
  const columns = new Set((result.results || []).map((column) => column.name));
  if (!columns.has('id')) throw new Error('Restore schema is missing the primary key for ' + table);
  cache.set(table, columns);
  return columns;
}

async function upsertSnapshotRow(db, table, row, overrides, cache) {
  if (!row || typeof row !== 'object' || row.id === undefined || row.id === null) {
    throw restoreError('পুনরুদ্ধারের জন্য রেকর্ডের আইডি পাওয়া যায়নি।', 409);
  }
  const allowed = await tableColumns(db, table, cache);
  const data = { ...row, ...(overrides || {}) };
  const columns = Object.keys(data).filter((key) => allowed.has(key));
  if (!columns.includes('id')) throw restoreError('পুনরুদ্ধারের রেকর্ডে আইডি নেই।', 409);
  const updateColumns = columns.filter((key) => key !== 'id');
  if (!updateColumns.length) throw restoreError('পুনরুদ্ধারের জন্য প্রয়োজনীয় ডেটা নেই।', 409);
  const quotedColumns = columns.map((key) => '"' + key + '"').join(', ');
  const updates = updateColumns.map((key) => '"' + key + '" = excluded."' + key + '"').join(', ');
  const sql = 'INSERT INTO "' + table + '" (' + quotedColumns + ') VALUES (' +
    columns.map(() => '?').join(', ') + ') ON CONFLICT("id") DO UPDATE SET ' + updates;
  return db.prepare(sql).bind(...columns.map((key) => data[key] === undefined ? null : data[key]));
}

const EDITABLE_SNAPSHOT_COLUMNS = {
  notes: new Set(['title', 'content', 'category', 'is_pinned']),
  parties: new Set(['name', 'phone', 'address', 'notes', 'is_pinned']),
  commodities: new Set(['name_bn', 'name_en', 'default_bag_weight_kg', 'notes']),
  AiDynamicOverride: new Set(['targetKey', 'content', 'overrideType', 'isActive']),
};

async function updateSnapshotColumns(db, table, row, changedColumns, cache) {
  if (!row || row.id === undefined || row.id === null) {
    throw restoreError('পূর্বাবস্থার রেকর্ড আইডি পাওয়া যায়নি।', 409);
  }
  const tableAllowed = EDITABLE_SNAPSHOT_COLUMNS[table];
  if (!tableAllowed || !Array.isArray(changedColumns) || !changedColumns.length) {
    throw restoreError('এই Edit Snapshot Restore করার জন্য অনুমোদিত কলাম পাওয়া যায়নি।', 409);
  }
  const schemaColumns = await tableColumns(db, table, cache);
  const columns = changedColumns.filter((column) => tableAllowed.has(column) && schemaColumns.has(column));
  if (!columns.length || columns.length !== changedColumns.length) {
    throw restoreError('Edit Snapshot-এ অননুমোদিত কলাম রয়েছে। কোনো ডেটা পরিবর্তন করা হয়নি।', 409);
  }
  const existing = await db.prepare('SELECT * FROM "' + table + '" WHERE id = ?').bind(row.id).first();
  if (!existing) throw restoreError('যে রেকর্ডটি Edit হয়েছিল সেটি আর সক্রিয় নেই। আগে মূল রেকর্ড Restore করুন।', 409);
  if (table === 'notes' && Number(existing.is_deleted || 0) === 1) {
    throw restoreError('নোটটি বর্তমানে রিসাইকেল বিনে আছে। আগে নোটটি Restore করুন।', 409);
  }
  if ((table === 'parties' || table === 'commodities') &&
      (Number(existing.is_deleted || 0) === 1 || Number(existing.is_active ?? 1) === 0)) {
    throw restoreError('হিসাব বা পণ্যটি বর্তমানে নিষ্ক্রিয়। আগে মূল রেকর্ড Restore করুন।', 409);
  }
  if (table === 'AiDynamicOverride' && Number(existing.isActive || 0) !== 1) {
    throw restoreError('ডিজাইন ওভাররাইডটি বর্তমানে নিষ্ক্রিয়। আগে Restore করুন।', 409);
  }

  const setClauses = columns.map((column) => '"' + column + '" = ?');
  const timestampColumn = table === 'AiDynamicOverride' ? '"updatedAt"' : '"updated_at"';
  if (schemaColumns.has(timestampColumn.replaceAll('"', ''))) {
    setClauses.push(timestampColumn + ' = CURRENT_TIMESTAMP');
  }
  const whereClause = table === 'AiDynamicOverride'
    ? 'id = ? AND isActive = 1'
    : (table === 'notes'
      ? 'id = ? AND COALESCE(is_deleted, 0) = 0'
      : 'id = ? AND COALESCE(is_deleted, 0) = 0 AND COALESCE(is_active, 1) = 1');
  return db.prepare(
    'UPDATE "' + table + '" SET ' + setClauses.join(', ') + ' WHERE ' + whereClause
  ).bind(...columns.map((column) => row[column] === undefined ? null : row[column]), row.id);
}

async function assertRestorable(db, table, id, label) {
  const existing = await db.prepare('SELECT * FROM "' + table + '" WHERE id = ?').bind(id).first();
  if (!existing) return;
  const isDeleted = Number(existing.is_deleted || 0) === 1;
  const isInactive = ((table === 'parties' || table === 'commodities') && Number(existing.is_active ?? 1) === 0)
    || (table === 'AiDynamicOverride' && Number(existing.isActive ?? 1) === 0);
  if (!isDeleted && !isInactive) {
    throw restoreError((label || 'রেকর্ড') + ' ইতিমধ্যে সক্রিয় আছে। নতুন করে Restore করা হয়নি।', 409);
  }
}

async function requireActiveParty(db, partyId) {
  if (!partyId) throw restoreError('লেনদেনের সংশ্লিষ্ট হিসাবের আইডি পাওয়া যায়নি।', 409);
  const party = await db.prepare(
    'SELECT id, opening_balance, current_balance, is_active, is_deleted FROM parties WHERE id = ?'
  ).bind(partyId).first();
  if (!party || Number(party.is_active || 0) !== 1 || Number(party.is_deleted || 0) === 1) {
    throw restoreError('সংশ্লিষ্ট গ্রাহক/সরবরাহকারীর হিসাব সক্রিয় নেই। আগে হিসাবটি Restore করুন।', 409);
  }
  return party;
}

async function requireActiveCommodity(db, commodityId) {
  if (!commodityId) throw restoreError('লেনদেনের পণ্যের আইডি পাওয়া যায়নি।', 409);
  const commodity = await db.prepare(
    'SELECT id, current_stock_kg, current_stock_bags, current_wac_per_kg, is_active, is_deleted FROM commodities WHERE id = ?'
  ).bind(commodityId).first();
  if (!commodity || Number(commodity.is_active || 0) !== 1 || Number(commodity.is_deleted || 0) === 1) {
    throw restoreError('সংশ্লিষ্ট পণ্য/কমোডিটি সক্রিয় নেই। আগে পণ্যটি Restore করুন।', 409);
  }
  return commodity;
}

function addPartyLedgerRecalculation(db, partyId, statements) {
  const recalculateRows = [
    'WITH ordered AS (',
    '  SELECT id,',
    '    ROUND(COALESCE((SELECT opening_balance FROM parties WHERE id = ?), 0) +',
    '      SUM(COALESCE(debit, 0) - COALESCE(credit, 0)) OVER (',
    '        ORDER BY entry_date ASC, id ASC',
    '        ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW',
    '      ), 2) AS next_balance',
    '  FROM party_ledger',
    '  WHERE party_id = ? AND COALESCE(is_deleted, 0) = 0',
    ')',
    'UPDATE party_ledger',
    'SET running_balance = (SELECT next_balance FROM ordered WHERE ordered.id = party_ledger.id)',
    'WHERE party_id = ? AND COALESCE(is_deleted, 0) = 0',
  ].join('\n');
  statements.push(db.prepare(recalculateRows).bind(partyId, partyId, partyId));
  statements.push(db.prepare(
    'UPDATE parties SET current_balance = COALESCE((' +
    'SELECT running_balance FROM party_ledger WHERE party_id = ? AND COALESCE(is_deleted, 0) = 0 ' +
    'ORDER BY entry_date DESC, id DESC LIMIT 1), opening_balance), updated_at = CURRENT_TIMESTAMP WHERE id = ?'
  ).bind(partyId, partyId));
}

async function addLinkedRows(db, payload, item, statements, cache) {
  const ledgerRows = Array.isArray(payload.ledger) ? payload.ledger : [];
  const cashRows = Array.isArray(payload.cash) ? payload.cash : [];
  const ledgerPartyIds = new Set();

  for (const row of ledgerRows) {
    await assertRestorable(db, 'party_ledger', row.id, 'লেজার এন্ট্রি');
    const sector = row.sector || item.sector || 'general';
    statements.push(await upsertSnapshotRow(db, 'party_ledger', row, {
      sector, is_deleted: 0, deleted_at: null,
    }, cache));
    if (row.party_id) ledgerPartyIds.add(Number(row.party_id));
  }

  for (const row of cashRows) {
    await assertRestorable(db, 'cashbook', row.id, 'ক্যাশবুক এন্ট্রি');
    statements.push(await upsertSnapshotRow(db, 'cashbook', row, {
      sector: row.sector || item.sector || 'general',
      is_deleted: 0, deleted_at: null,
    }, cache));
  }

  return ledgerPartyIds;
}

async function addDirectPartyDelta(db, partyId, delta, statements) {
  if (!partyId || !delta) return;
  await requireActiveParty(db, partyId);
  statements.push(db.prepare(
    'UPDATE parties SET current_balance = ROUND(COALESCE(current_balance, 0) + ?, 2), updated_at = CURRENT_TIMESTAMP WHERE id = ?'
  ).bind(delta, partyId));
}

export async function restoreRecycleBinItem(db, item, recId) {
  if (!db) throw restoreError('রেকর্ড Restore করার জন্য স্থায়ী ডাটাবেজ সংযোগ প্রয়োজন।', 503);
  if (!item || !item.payload_json) throw restoreError('Restore-এর মূল ডেটা পাওয়া যায়নি। রিসাইকেল আইটেমটি অক্ষত রাখা হয়েছে।', 409);

  let payload;
  try {
    payload = JSON.parse(item.payload_json);
  } catch {
    throw restoreError('রিসাইকেল আইটেমের ডেটা নষ্ট বা অসম্পূর্ণ। কোনো রেকর্ড পরিবর্তন করা হয়নি।', 409);
  }
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw restoreError('রিসাইকেল আইটেমের ডেটা সঠিক নয়। কোনো রেকর্ড পরিবর্তন করা হয়নি।', 409);
  }

  const statements = [];
  const cache = new Map();
  const sector = item.sector || 'general';
  const moduleType = item.module_type;

  if (moduleType === 'purchase') {
    const purchase = payload.purchase;
    if (!purchase || !purchase.id || !purchase.commodity_id || !purchase.party_id) {
      throw restoreError('ক্রয় রেকর্ডের প্রয়োজনীয় তথ্য অনুপস্থিত। রিসাইকেল আইটেমটি রাখা হয়েছে।', 409);
    }
    await assertRestorable(db, 'purchases', purchase.id, 'ক্রয় রেকর্ড');
    await requireActiveCommodity(db, purchase.commodity_id);
    await requireActiveParty(db, purchase.party_id);

    const weightKg = asNumber(purchase.net_weight_kg);
    const bags = asNumber(purchase.bags_count);
    const cost = asNumber(purchase.total_landed_cost || purchase.gross_amount);
    if (weightKg <= 0 || bags < 0 || cost < 0) {
      throw restoreError('ক্রয় রেকর্ডের ওজন বা মূল্য সঠিক নয়।', 409);
    }

    statements.push(await upsertSnapshotRow(db, 'purchases', purchase, {
      sector: purchase.sector || item.sector || 'mustard',
      is_deleted: 0, deleted_at: null,
    }, cache));

    statements.push(db.prepare([
      'UPDATE commodities SET',
      ' current_stock_kg = COALESCE(current_stock_kg, 0) + ?,',
      ' current_stock_bags = COALESCE(current_stock_bags, 0) + ?,',
      ' current_wac_per_kg = CASE WHEN COALESCE(current_stock_kg, 0) + ? > 0',
      '  THEN ROUND(((COALESCE(current_stock_kg, 0) * COALESCE(current_wac_per_kg, 0)) + ?) / (COALESCE(current_stock_kg, 0) + ?), 2)',
      '  ELSE 0 END,',
      ' current_wac_per_mon = CASE WHEN COALESCE(current_stock_kg, 0) + ? > 0',
      '  THEN ROUND((((COALESCE(current_stock_kg, 0) * COALESCE(current_wac_per_kg, 0)) + ?) / (COALESCE(current_stock_kg, 0) + ?)) * 40, 2)',
      '  ELSE 0 END,',
      ' updated_at = CURRENT_TIMESTAMP',
      'WHERE id = ? AND COALESCE(is_deleted, 0) = 0 AND COALESCE(is_active, 1) = 1',
    ].join('\n')).bind(
      weightKg, bags, weightKg, cost, weightKg, weightKg, cost, weightKg, purchase.commodity_id
    ));

    const ledgerPartyIds = await addLinkedRows(db, payload, item, statements, cache);
    for (const partyId of ledgerPartyIds) {
      await requireActiveParty(db, partyId);
      addPartyLedgerRecalculation(db, partyId, statements);
    }
    if (!ledgerPartyIds.has(Number(purchase.party_id))) {
      await addDirectPartyDelta(
        db,
        purchase.party_id,
        asNumber(purchase.paid_amount) - asNumber(purchase.gross_amount),
        statements
      );
    }
  } else if (moduleType === 'sale') {
    const sales = Array.isArray(payload.sales) ? payload.sales : (payload.sale ? [payload.sale] : []);
    if (!sales.length) throw restoreError('বিক্রয় রেকর্ডের তথ্য পাওয়া যায়নি। রিসাইকেল আইটেমটি রাখা হয়েছে।', 409);

    const commodityTotals = new Map();
    const partyDeltas = new Map();
    for (const sale of sales) {
      if (!sale || !sale.id || !sale.commodity_id || !sale.party_id) {
        throw restoreError('বিক্রয় রেকর্ডের প্রয়োজনীয় তথ্য অনুপস্থিত।', 409);
      }
      await assertRestorable(db, 'sales', sale.id, 'বিক্রয় রেকর্ড');
      const commodity = await requireActiveCommodity(db, sale.commodity_id);
      await requireActiveParty(db, sale.party_id);

      const weightKg = asNumber(sale.net_weight_kg);
      const bags = asNumber(sale.bags_count);
      if (weightKg <= 0 || bags < 0) throw restoreError('বিক্রয়ের ওজন সঠিক নয়।', 409);
      const total = commodityTotals.get(Number(sale.commodity_id)) || {
        weightKg: 0,
        bags: 0,
        stockKg: asNumber(commodity.current_stock_kg),
        stockBags: asNumber(commodity.current_stock_bags),
      };
      total.weightKg += weightKg;
      total.bags += bags;
      commodityTotals.set(Number(sale.commodity_id), total);

      const delta = asNumber(sale.net_invoice_amount || sale.gross_amount) - asNumber(sale.paid_amount);
      partyDeltas.set(Number(sale.party_id), (partyDeltas.get(Number(sale.party_id)) || 0) + delta);

      statements.push(await upsertSnapshotRow(db, 'sales', sale, {
        sector: sale.sector || item.sector || 'mustard',
        is_deleted: 0, deleted_at: null,
      }, cache));
    }

    for (const [commodityId, total] of commodityTotals) {
      if (total.stockKg < total.weightKg || total.stockBags < total.bags) {
        throw restoreError('বর্তমান স্টক যথেষ্ট নয়। স্টক সমন্বয় না করে বিক্রয় Restore করা হয়নি।', 409);
      }
      statements.push(db.prepare([
        'UPDATE commodities SET',
        ' current_stock_kg = CASE WHEN COALESCE(current_stock_kg, 0) >= ? THEN COALESCE(current_stock_kg, 0) - ? ELSE NULL END,',
        ' current_stock_bags = CASE WHEN COALESCE(current_stock_bags, 0) >= ? THEN COALESCE(current_stock_bags, 0) - ? ELSE NULL END,',
        ' updated_at = CURRENT_TIMESTAMP',
        'WHERE id = ? AND COALESCE(is_deleted, 0) = 0 AND COALESCE(is_active, 1) = 1',
      ].join('\n')).bind(total.weightKg, total.weightKg, total.bags, total.bags, commodityId));
    }

    const ledgerPartyIds = await addLinkedRows(db, payload, item, statements, cache);
    for (const partyId of ledgerPartyIds) {
      await requireActiveParty(db, partyId);
      addPartyLedgerRecalculation(db, partyId, statements);
    }
    for (const [partyId, delta] of partyDeltas) {
      if (!ledgerPartyIds.has(partyId)) await addDirectPartyDelta(db, partyId, delta, statements);
    }
  } else if (moduleType === 'shrinkage') {
    const adjustment = payload.adjustment;
    if (!adjustment || !adjustment.id || !adjustment.commodity_id) {
      throw restoreError('স্টক সমন্বয়ের রেকর্ড পাওয়া যায়নি। রিসাইকেল আইটেমটি রাখা হয়েছে।', 409);
    }
    await assertRestorable(db, 'stock_adjustments', adjustment.id, 'স্টক সমন্বয়');
    const commodity = await requireActiveCommodity(db, adjustment.commodity_id);
    const weightKg = asNumber(adjustment.lost_weight_kg);
    const bags = asNumber(adjustment.lost_bags);
    if (weightKg < 0 || bags < 0 || (weightKg === 0 && bags === 0)) {
      throw restoreError('স্টক সমন্বয়ের পরিমাণ সঠিক নয়।', 409);
    }
    if (asNumber(commodity.current_stock_kg) < weightKg || asNumber(commodity.current_stock_bags) < bags) {
      throw restoreError('বর্তমান স্টক যথেষ্ট নয়। স্টক সমন্বয় না করে রেকর্ড Restore করা হয়নি।', 409);
    }
    statements.push(await upsertSnapshotRow(db, 'stock_adjustments', adjustment, {
      is_deleted: 0, deleted_at: null,
    }, cache));
    statements.push(db.prepare([
      'UPDATE commodities SET',
      ' current_stock_kg = CASE WHEN COALESCE(current_stock_kg, 0) >= ? THEN COALESCE(current_stock_kg, 0) - ? ELSE NULL END,',
      ' current_stock_bags = CASE WHEN COALESCE(current_stock_bags, 0) >= ? THEN COALESCE(current_stock_bags, 0) - ? ELSE NULL END,',
      ' updated_at = CURRENT_TIMESTAMP',
      'WHERE id = ? AND COALESCE(is_deleted, 0) = 0 AND COALESCE(is_active, 1) = 1',
    ].join('\n')).bind(weightKg, weightKg, bags, bags, adjustment.commodity_id));
  } else if (moduleType === 'party' || moduleType === 'customer' || moduleType === 'creditor') {
    const party = payload.party || payload.customer || payload.creditor || payload;
    if (!party || !party.id) throw restoreError('হিসাবের রেকর্ড পাওয়া যায়নি।', 409);
    await assertRestorable(db, 'parties', party.id, 'হিসাব');
    statements.push(await upsertSnapshotRow(db, 'parties', party, {
      sector: party.sector || sector || 'general',
      is_active: 1, is_deleted: 0, deleted_at: null,
    }, cache));
  } else if (moduleType === 'crop' || moduleType === 'commodity') {
    const commodity = payload.commodity || payload.crop || payload;
    if (!commodity || !commodity.id) throw restoreError('পণ্যের রেকর্ড পাওয়া যায়নি।', 409);
    await assertRestorable(db, 'commodities', commodity.id, 'পণ্য');
    statements.push(await upsertSnapshotRow(db, 'commodities', commodity, {
      sector: commodity.sector || sector || 'mustard',
      is_active: 1, is_deleted: 0, deleted_at: null,
    }, cache));
  } else if (moduleType === 'cashbook' || moduleType === 'cash') {
    const entry = payload.entry || payload;
    if (!entry || !entry.id) throw restoreError('ক্যাশবুক এন্ট্রি পাওয়া যায়নি।', 409);
    await assertRestorable(db, 'cashbook', entry.id, 'ক্যাশবুক এন্ট্রি');
    statements.push(await upsertSnapshotRow(db, 'cashbook', entry, {
      sector: entry.sector || sector || 'general',
      is_deleted: 0, deleted_at: null,
    }, cache));
    if (entry.party_id) {
      await requireActiveParty(db, entry.party_id);
      const amount = asNumber(entry.amount);
      const isInflow = entry.category === 'DUE_COLLECTION' || entry.entry_type === 'INFLOW';
      const isOutflow = entry.category === 'SUPPLIER_PAYMENT' || entry.entry_type === 'OUTFLOW';
      const delta = isInflow ? -amount : (isOutflow ? amount : 0);
      if (delta) await addDirectPartyDelta(db, entry.party_id, delta, statements);
    }
  } else if (moduleType === 'expense') {
    const expense = payload.expense || payload;
    if (!expense || !expense.id) throw restoreError('খরচের রেকর্ড পাওয়া যায়নি।', 409);
    const existing = await db.prepare('SELECT * FROM expenses WHERE id = ?').bind(expense.id).first();
    if (existing && Number(existing.is_deleted || 0) === 0) {
      throw restoreError('খরচের রেকর্ডটি ইতিমধ্যে সক্রিয় আছে।', 409);
    }
    if (!existing && (expense.posting_key || expense.account_id || expense.category_override)) {
      throw restoreError('মূল খরচের রেকর্ড নেই। স্বয়ংক্রিয় Restore-এ ক্যাশবুকের হিসাব পরিবর্তন করা হয়নি।', 409);
    }
    statements.push(await upsertSnapshotRow(db, 'expenses', expense, {
      sector: expense.sector || sector || 'general',
      is_deleted: 0, deleted_at: null,
    }, cache));
  } else if (moduleType === 'note') {
    const note = payload.note || payload;
    if (!note || !note.id) throw restoreError('নোটের রেকর্ড পাওয়া যায়নি।', 409);
    await assertRestorable(db, 'notes', note.id, 'নোট');
    statements.push(await upsertSnapshotRow(db, 'notes', note, {
      is_deleted: 0, deleted_at: null,
    }, cache));
  } else if (moduleType === 'note_edit') {
    const note = payload.note || payload;
    statements.push(await updateSnapshotColumns(db, 'notes', note, payload.changedColumns, cache));
  } else if (moduleType === 'party_edit') {
    const party = payload.party || payload;
    statements.push(await updateSnapshotColumns(db, 'parties', party, payload.changedColumns, cache));
  } else if (moduleType === 'commodity_edit') {
    const commodity = payload.commodity || payload;
    statements.push(await updateSnapshotColumns(db, 'commodities', commodity, payload.changedColumns, cache));
  } else if (moduleType === 'AI_OVERRIDE') {
    const override = payload.override || payload;
    if (!override || !override.id) throw restoreError('ডিজাইন ওভাররাইডের রেকর্ড পাওয়া যায়নি।', 409);
    await assertRestorable(db, 'AiDynamicOverride', override.id, 'ডিজাইন ওভাররাইড');
    statements.push(await upsertSnapshotRow(db, 'AiDynamicOverride', override, {
      isActive: 1,
    }, cache));
  } else if (moduleType === 'AI_OVERRIDE_EDIT') {
    const override = payload.override || payload;
    statements.push(await updateSnapshotColumns(db, 'AiDynamicOverride', override, payload.changedColumns, cache));
  } else if (moduleType === 'ledger') {
    const entry = payload.entry;
    if (!entry || !entry.id || !entry.party_id) throw restoreError('লেজার এন্ট্রি বা সংশ্লিষ্ট হিসাব পাওয়া যায়নি।', 409);
    await assertRestorable(db, 'party_ledger', entry.id, 'লেজার এন্ট্রি');
    await requireActiveParty(db, entry.party_id);
    statements.push(await upsertSnapshotRow(db, 'party_ledger', entry, {
      sector: entry.sector || sector || 'general',
      is_deleted: 0, deleted_at: null,
    }, cache));
    addPartyLedgerRecalculation(db, entry.party_id, statements);
  } else {
    throw restoreError('এই ধরনের রিসাইকেল আইটেম Restore করার নিয়ম পাওয়া যায়নি। আইটেমটি মুছে ফেলা হয়নি।', 409);
  }

  statements.push(db.prepare('DELETE FROM recycle_bin WHERE id = ?').bind(recId));
  await db.batch(statements);
  return { message: 'রেকর্ডটি সফলভাবে পুনরুদ্ধার (Restore) করা হয়েছে' };
}
