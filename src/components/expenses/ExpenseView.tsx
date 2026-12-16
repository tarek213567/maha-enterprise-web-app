import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, Building, Coffee, Plus, Printer, Receipt, Search, Tag, Truck, Users, Wrench, X, Zap } from 'lucide-react';
import type { Expense, ExpenseAccount, ExpenseCategory, SectorType } from '../../types';
import { dbService } from '../../services/api';
import { formatBanglaCurrency, formatDate, parseSmartNumber, toEnglishDigits } from '../../utils/bengaliNumbers';
import { getSectorLabel, useSector } from '../../context/SectorContext';

const CATEGORIES = [
  { key: 'RENT', label: 'গুদাম ভাড়া', icon: Building },
  { key: 'GADDI', label: 'গদি খরচ', en: 'Office / Gaddi Expenses', icon: Building },
  { key: 'ELECTRICITY', label: 'বিদ্যুৎ ও জেনারেটর বিল', icon: Zap },
  { key: 'SALARY', label: 'কর্মচারীর বেতন ও মজুরি', icon: Users },
  { key: 'LABOR', label: 'লেবার / চাতাল কুলি খরচ', icon: Users },
  { key: 'FOOD_ENTERTAINMENT', label: 'নাস্তা ও আপ্যায়ন (চা/খাবার)', icon: Coffee },
  { key: 'TRANSPORT', label: 'যাতায়াত ও লোকাল পরিবহন', icon: Truck },
  { key: 'REPAIR', label: 'যন্ত্রপাতি ও ওজন স্কেল মেরামত', icon: Wrench },
  { key: 'TAX_LEGAL', label: 'পৌর ট্যাক্স / লাইসেন্স ফি', icon: Receipt },
  { key: 'MISC', label: 'অন্যান্য বিবিধ খরচ', icon: Tag },
] satisfies {key: ExpenseCategory; label: string; en?: string; icon: typeof Building}[];

const sectors: SectorType[] = ['general', 'jute', 'maize', 'mustard'];
const label = (value: string) => CATEGORIES.find(c => c.key === value)?.label ?? value;
const panel = 'bg-[var(--surface)] rounded-2xl border border-[var(--border-color)] shadow-sm';
const input = 'w-full px-3 py-2 bg-[var(--surface-secondary)] border border-[var(--border-color)] rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-amber-500';
const button = 'rounded-xl border border-[var(--border-color)] px-3 py-2 text-xs font-bold hover:bg-[var(--surface-secondary)] disabled:opacity-50';
const primary = button + ' bg-emerald-700 text-white hover:bg-emerald-600';
const th = 'py-3 px-4 whitespace-nowrap';
const td = 'py-3 px-4';
const rowClass = 'border-t border-[var(--border-color)] hover:bg-[var(--surface-secondary)]';
const headClass = 'bg-[var(--surface-secondary)] text-xs font-bold print:bg-white';
const sum = (rows: Expense[]) => rows.reduce((total, row) => total + Number(row.amount), 0);
const today = () => new Date().toLocaleDateString('sv-SE', {timeZone:'Asia/Dhaka'});
const rangeEmpty = { from: '', to: '' };
type Range = typeof rangeEmpty;
const inRange = (row: Expense, range: Range) =>
  (!range.from || row.expense_date >= range.from) && (!range.to || row.expense_date <= range.to);
const categoryOptions = CATEGORIES.map(c => <option key={c.key} value={c.key} title={c.en}>{c.label}</option>);
const normalize = (value: string) => toEnglishDigits(value).normalize('NFKC').trim().toLowerCase();
type AccountFields = Pick<ExpenseAccount, 'name'|'phone'|'address'|'category'|'sector'>;
type AccountForm = AccountFields & { id?: number };
type TransactionForm = {
  id?: number; postingKey?: string; account: string; expenseDate: string; category: ExpenseCategory; sector: SectorType;
  amount: string; paidTo: string; paymentMode: 'CASH'|'BANK'; notes: string;
};
type Group = { key: string; account?: ExpenseAccount; name: string; sector: SectorType; category: ExpenseCategory; rows: Expense[] };
type Editor = {kind:'account'; fields:AccountForm} | {kind:'transaction'; fields:TransactionForm};
type Deletion = {kind:'account'|'transaction'; id:number; name:string};

function DateFilters({ value, onChange }: { value: Range; onChange: (range: Range) => void }) {
  return <>
    <label className="text-xs font-semibold">শুরুর তারিখ<input className={input} type="date" value={value.from} max={value.to || undefined} onChange={e => onChange({...value, from:e.target.value})}/></label>
    <label className="text-xs font-semibold">শেষের তারিখ<input className={input} type="date" value={value.to} min={value.from || undefined} onChange={e => onChange({...value, to:e.target.value})}/></label>
  </>;
}

function Modal({ title, close, busy, children }: { title:string; close:()=>void; busy:boolean; children:React.ReactNode }) {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape' && !busy) close(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [close, busy]);
  return <div className="fixed inset-0 z-[100] bg-black/60 p-3 flex items-center justify-center print:hidden">
    <section role="dialog" aria-modal="true" aria-label={title} className={panel + ' w-full max-w-lg max-h-[90dvh] overflow-auto p-5'}>
      <div className="mb-4 flex justify-between items-center"><h2 className="font-extrabold">{title}</h2><button type="button" className={button} disabled={busy} aria-label="বন্ধ করুন" onClick={close}><X size={16}/></button></div>
      {children}
    </section>
  </div>;
}

export const ExpenseView: React.FC = () => {
  const { activeSector } = useSector();
  const sectorDefault = activeSector === 'all' ? 'general' : activeSector;
  const [expenses, setExpenses] = useState<Expense[]>([]);
  const [accounts, setAccounts] = useState<ExpenseAccount[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [accountLoadError, setAccountLoadError] = useState('');
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [editor, setEditor] = useState<Editor | null>(null);
  const [deletion, setDeletion] = useState<Deletion | null>(null);
  const [busy, setBusy] = useState(false);
  const writePending = useRef(false);
  const request = useRef(0);
  const [search, setSearch] = useState('');
  const [categoryFilter, setCategoryFilter] = useState('');
  const [range, setRange] = useState<Range>(rangeEmpty);
  const [ledgerRange, setLedgerRange] = useState<Range>(rangeEmpty);
  const [selectedKey, setSelectedKey] = useState('');
  const [assignAfterCreate, setAssignAfterCreate] = useState<Expense | null>(null);

  const load = useCallback(async () => {
    const version = ++request.current;
    setLoading(true);
    setLoadError('');
    try {
      // Expense history is essential to the ledger; saved-account suggestions are optional.
      // A failure to load accounts must never block a direct expense entry.
      const [expenseResult, accountResult] = await Promise.allSettled([
        dbService.expenses.getAll(undefined, activeSector), dbService.expenses.getAccounts(activeSector),
      ]);
      if (version !== request.current) return;
      if (expenseResult.status === 'fulfilled') {
        setExpenses(expenseResult.value);
        setLoadError('');
      } else {
        setExpenses([]);
        setLoadError('খরচের তালিকা লোড করা যায়নি। আবার চেষ্টা করুন।');
      }
      if (accountResult.status === 'fulfilled') {
        setAccounts(accountResult.value);
        setAccountLoadError('');
      } else {
        setAccounts([]);
        setAccountLoadError('আগের খরচের হিসাবের তালিকা লোড করা যায়নি। তবে হিসাব ছাড়াই সরাসরি খরচ এন্ট্রি করতে পারবেন।');
      }
    } finally {
      if (version === request.current) setLoading(false);
    }
  }, [activeSector]);

  useEffect(() => {
    setSelectedKey(''); setLedgerRange(rangeEmpty);
    setError(''); setMessage('');
    void load();
    return () => { ++request.current; };
  }, [load]);

  const accountMap = useMemo(() => new Map(accounts.map(account => [account.id, account])), [accounts]);
  const groups = useMemo(() => {
    const index = new Map<string, Group>();
    for (const account of accounts) index.set('a' + account.id, {
      key:'a' + account.id, account, name:account.name, sector:account.sector, category:account.category, rows:[],
    });
    for (const row of expenses) {
      const linked = row.account_id == null ? undefined : index.get('a' + row.account_id);
      if (linked) linked.rows.push(row);
      else index.set('e' + row.id, { key:'e' + row.id, name:row.paid_to || 'নামহীন খরচ', sector:row.sector || 'general', category:row.category, rows:[row] });
    }
    for (const group of index.values()) group.rows.sort((a,b) => b.expense_date.localeCompare(a.expense_date) || b.id-a.id);
    return [...index.values()].sort((a,b) => (b.rows[0]?.expense_date || '').localeCompare(a.rows[0]?.expense_date || '') || a.name.localeCompare(b.name, 'bn'));
  }, [accounts, expenses]);

  const selected = groups.find(group => group.key === selectedKey);
  const ledgerRows = selected?.rows.filter(row => inRange(row, ledgerRange)) ?? [];
  const query = normalize(search);
  const visibleGroups = groups.flatMap(group => {
    const categories = [group.category, ...group.rows.map(row => row.category)];
    if (query && ![group.name, group.account?.phone, group.account?.address, ...categories.flatMap(key => [label(key), key])].some(value => value && normalize(value).includes(query))) return [];
    const matching = group.rows.filter(row => inRange(row, range) && (!categoryFilter || row.category === categoryFilter));
    if ((range.from || range.to || categoryFilter) && matching.length === 0 && (group.rows.length || range.from || range.to || group.category !== categoryFilter)) return [];
    return [{...group, rows:matching}];
  });

  const closeLedger = () => { setSelectedKey(''); setLedgerRange(rangeEmpty); };
  const openLedger = (key:string) => { setLedgerRange(rangeEmpty); setSelectedKey(key); };
  const closeEditor = () => { setEditor(null); setAssignAfterCreate(null); setError(''); };
  function openAccount(account?: ExpenseAccount, legacy?: Expense) {
    setError(''); setMessage(''); setAssignAfterCreate(legacy ?? null);
    setEditor({kind:'account',fields:account ? {...account} : {
      name:legacy?.paid_to || '', phone:'', address:'', category:legacy?.category || 'FOOD_ENTERTAINMENT', sector:legacy ? legacy.sector || 'general' : sectorDefault,
    }});
  }
  function openTransaction(account?: ExpenseAccount, row?: Expense) {
    setError(''); setMessage('');
    setEditor({kind:'transaction', fields:{
      id:row?.id, postingKey:row ? undefined : crypto.randomUUID(), account:String(account?.id ?? row?.account_id ?? ''), expenseDate:row?.expense_date || today(),
      category:row?.category || account?.category || 'FOOD_ENTERTAINMENT',
      sector:row?.sector || account?.sector || (row ? 'general' : sectorDefault),
      amount:row ? String(row.amount) : '', paidTo:row?.paid_to || account?.name || '', paymentMode:row?.payment_mode || 'CASH', notes:row?.notes || '',
    }});
  }
  function chooseAccount(fields:TransactionForm, next:string) {
    const account = accountMap.get(Number(next));
    setEditor({kind:'transaction', fields:{
      ...fields, account:next,
      // Linking legacy history does not change its sector, category, date or amount.
      ...(!fields.id && account ? { category:account.category, sector:account.sector, paidTo:account.name } : {}),
    }});
  }

  const runWrite = async (action: () => Promise<void>) => {
    if (writePending.current) return;
    writePending.current = true; setBusy(true); setError(''); setMessage('');
    try { await action(); }
    catch (err) { setError(err instanceof Error ? err.message : 'খরচের হিসাব সংরক্ষণে সমস্যা হয়েছে।'); }
    finally { writePending.current = false; setBusy(false); }
  };

  function saveEditor(event:React.FormEvent) {
    event.preventDefault();
    if (!editor) return;
    if (editor.kind === 'account') {
      const { id, name, phone, address, category, sector } = editor.fields;
      const data = { name:name.trim(), phone:phone.trim(), address:address.trim(), category, sector };
      if (!data.name) { setError('হিসাবের নাম লিখুন।'); return; }
      if (data.phone && !/^\+?\d{7,15}$/.test(normalize(data.phone).replace(/[\s()-]/g,''))) {
        setError('সঠিক মোবাইল নম্বর লিখুন, অথবা ঘরটি ফাঁকা রাখুন।'); return;
      }
      void runWrite(async () => {
        const saved = id ? await dbService.expenses.updateAccount(id, data) : await dbService.expenses.createAccount(data);
        const legacy = assignAfterCreate;
        closeEditor();
        setAccounts(current => {
          const next = current.filter(account => account.id !== saved.id);
          if (activeSector === 'all' || saved.sector === 'general' || saved.sector === activeSector) next.push(saved);
          return next;
        });
        setMessage('খরচের হিসাব সংরক্ষিত হয়েছে।');
        if (legacy && !id) openTransaction(saved, legacy);
      });
      return;
    }
    const f = editor.fields;
    const amount = parseSmartNumber(f.amount);
    if (!f.expenseDate || !Number.isFinite(amount) || amount <= 0) { setError('সঠিক তারিখ ও ধনাত্মক টাকার পরিমাণ দিন।'); return; }
    const account = accountMap.get(Number(f.account));
    if (f.account && !account) {
      setError('নির্বাচিত খরচের হিসাব পাওয়া যাচ্ছে না। তালিকা আবার লোড করুন বা অন্য হিসাব নির্বাচন করুন।');
      return;
    }
    const payload = {
      expense_date:f.expenseDate, category:f.category, amount, account_id:account?.id ?? null,
      paid_to:f.paidTo.trim() || account?.name || 'অন্যান্য', payment_mode:f.paymentMode, sector:f.sector, notes:f.notes.trim(),
    };
    void runWrite(async () => {
      if (f.id) await dbService.expenses.update(f.id, payload);
      else await dbService.expenses.create({...payload, posting_key:f.postingKey});
      if (selectedKey === 'e' + f.id && account) setSelectedKey('a' + account.id);
      closeEditor(); setMessage('খরচ সংরক্ষিত হয়েছে।'); await load();
    });
  }

  const startDelete = (kind:Deletion['kind'], id:number, name:string) => {
    setError(''); setMessage(''); setDeletion({kind,id,name});
  };
  const deleteSelected = () => {
    if (!deletion) return;
    void runWrite(async () => {
      if (deletion.kind === 'account') {
        await dbService.expenses.deleteAccount(deletion.id);
        if (selectedKey === 'a' + deletion.id) closeLedger();
      } else {
        await dbService.expenses.delete(deletion.id);
        if (selectedKey === 'e' + deletion.id) closeLedger();
      }
      setDeletion(null); setMessage('রেকর্ড মুছে ফেলা হয়েছে।'); await load();
    });
  };

  return <div className="p-2 sm:p-4 space-y-4 max-w-[1550px] mx-auto w-full text-[var(--text-primary)] print:text-black">
    {message && <p role="status" className="rounded-xl border border-emerald-600/30 p-3 text-sm text-emerald-700 dark:text-emerald-300 print:hidden">{message}</p>}
    {loadError && <div role="alert" className="rounded-xl border border-rose-600/30 p-3 text-sm print:hidden">{loadError} <button className={button} onClick={() => void load()}>আবার চেষ্টা করুন</button></div>}

    {selected ? <>
      <section className={panel + ' p-4 flex flex-wrap justify-between items-start gap-3 print:border-0'}>
        <div>
          <button type="button" className={button + ' mb-2 inline-flex gap-1.5 items-center'} onClick={closeLedger}><ArrowLeft size={15}/> খরচের হিসাবে ফিরুন</button>
          <h1 className="text-xl font-extrabold">{selected.name} · খরচের লেজার</h1>
          <p className="text-sm mt-1">{[selected.account?.phone, selected.account?.address, label(selected.category), getSectorLabel(selected.sector)].filter(Boolean).join(' · ')}</p>
          {!selected.account && <p className="text-xs text-amber-700 dark:text-amber-300 mt-1 print:hidden">পুরনো লেনদেনটি কোনো হিসাবে যুক্ত নয়। সম্পাদনা করে সঠিক হিসাব বেছে নিন, অথবা এই ব্যক্তি বা প্রতিষ্ঠানের জন্য নতুন হিসাব খুলুন।</p>}
          <p className="text-sm mt-2">সব লেনদেনের মোট খরচ: <strong>{formatBanglaCurrency(sum(selected.rows))}</strong></p>
        </div>
        <div className="flex flex-wrap gap-2 print:hidden">
          {selected.account
            ? <button className={primary} onClick={() => openTransaction(selected.account)}>+ খরচ যোগ করুন</button>
            : <button className={primary} onClick={() => openAccount(undefined, selected.rows[0])}>+ নতুন হিসাব তৈরি করুন</button>}
          <button className={button + ' inline-flex items-center gap-1.5'} onClick={() => void dbService.system.print()}><Printer size={15} className="text-amber-500"/> লেজার প্রিন্ট</button>
        </div>
      </section>
      <div className={panel + ' p-3 flex flex-wrap items-end gap-3 print:border-0'}>
        <div className="flex flex-wrap items-end gap-2 print:hidden"><DateFilters value={ledgerRange} onChange={setLedgerRange}/></div>
        {(ledgerRange.from || ledgerRange.to) && <p className="text-sm">সময়সীমা: {ledgerRange.from ? formatDate(ledgerRange.from) : 'শুরু'} থেকে {ledgerRange.to ? formatDate(ledgerRange.to) : 'বর্তমান'} পর্যন্ত</p>}
        <p className="text-sm font-bold ms-auto">নির্বাচিত সময়ের মোট খরচ: {formatBanglaCurrency(sum(ledgerRows))}</p>
      </div>
      <div className={panel + ' overflow-x-auto print:overflow-visible print:border-0'}>
        <table className="w-full text-left text-xs border-collapse">
          <thead className={headClass}><tr>
            {['তারিখ','খরচের খাত','খরচের পরিমাণ','পরিশোধের মাধ্যম','সেক্টর','বিবরণ / মন্তব্য'].map(name => <th key={name} scope="col" className={th}>{name}</th>)}
            <th className={th + ' print:hidden'} scope="col">অ্যাকশন</th>
          </tr></thead>
          <tbody>{ledgerRows.length ? ledgerRows.map(row => <tr key={row.id} className={rowClass}>
            <td className={td + ' whitespace-nowrap'}>{formatDate(row.expense_date)}</td>
            <td className={td}>{label(row.category)}</td>
            <td className={td + ' font-bold whitespace-nowrap'}>{formatBanglaCurrency(row.amount)}</td>
            <td className={td}>{row.payment_mode === 'BANK' ? 'ব্যাংক' : 'নগদ'}</td>
            <td className={td}>{getSectorLabel(row.sector || 'general')}</td>
            <td className={td + ' min-w-32 break-words'}>{row.notes || '—'}</td>
            <td className={td + ' print:hidden'}><div className="flex gap-1.5 whitespace-nowrap">
              <button className={button} onClick={() => openTransaction(selected.account, row)}>সম্পাদনা</button>
              <button className={button + ' text-rose-700 dark:text-rose-400'} onClick={() => startDelete('transaction', row.id, formatBanglaCurrency(row.amount))}>মুছুন</button>
            </div></td>
          </tr>) : <tr><td colSpan={7} className="p-8 text-center">এই সময়ে কোনো লেনদেন নেই।</td></tr>}</tbody>
        </table>
      </div>
    </> : <>
      <section className={panel + ' p-4 flex flex-wrap justify-between items-center gap-3 print:border-0'}>
        <div className="flex gap-3 items-center">
          <span className="rounded-xl bg-amber-500/10 border border-amber-500/30 text-amber-600 p-2.5"><Receipt size={24}/></span>
          <div><h1 className="text-xl font-extrabold">আড়ত পরিচালন খরচ খাতা</h1>
            <p className="text-xs mt-1">মোট পরিচালন খরচ: <strong className="text-sm font-bold">{loading || loadError ? '—' : formatBanglaCurrency(sum(expenses))}</strong></p>
            <p className="text-xs mt-0.5">{getSectorLabel(activeSector)}</p>
          </div>
        </div>
        <div className="flex gap-2 flex-wrap print:hidden">
          <button className={button + ' inline-flex items-center gap-1.5'} onClick={() => void dbService.system.print()}><Printer size={15} className="text-amber-500"/> খরচের খাতা প্রিন্ট</button>
          <button className={button + ' inline-flex items-center gap-1.5'} disabled={loading || !!loadError} onClick={() => openAccount()}><Plus size={15}/> নতুন খরচের হিসাব</button>
          <button
            type="button"
            className={primary + ' inline-flex items-center gap-1.5'}
            disabled={loading}
            title="খরচের হিসাব ছাড়াই সরাসরি নতুন এন্ট্রি করুন"
            onClick={() => openTransaction()}
          ><Plus size={15}/> নতুন খরচ এন্ট্রি</button>
        </div>
      </section>
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3 print:hidden">
        {CATEGORIES.map(({ key, label, icon:Icon }) => <button key={key} type="button" className={panel + ' p-3 text-left hover:border-amber-500 ' + (categoryFilter === key ? 'ring-2 ring-amber-500' : '')} aria-pressed={categoryFilter === key} onClick={() => setCategoryFilter(categoryFilter === key ? '' : key)}>
          <span className="flex items-center gap-2 text-xs font-semibold"><Icon size={15} className="shrink-0 text-emerald-600 dark:text-emerald-400"/>{label}</span>
          <strong className="mt-1 block">{loading || loadError ? '—' : formatBanglaCurrency(sum(expenses.filter(row => row.category === key)))}</strong>
        </button>)}
      </div>
      <div className={panel + ' p-3 grid gap-2 sm:grid-cols-2 lg:grid-cols-5 items-end print:hidden'}>
        <label className="relative lg:col-span-2">
          <Search size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400"/>
          <input className={input + ' pl-9'} type="search" value={search} onChange={e => setSearch(e.target.value)} aria-label="খরচের হিসাব খুঁজুন" placeholder="নাম, প্রতিষ্ঠান, মোবাইল বা খরচের খাত খুঁজুন…"/>
        </label>
        <label className="text-xs font-semibold">খরচের খাত<select className={input} value={categoryFilter} onChange={e => setCategoryFilter(e.target.value)}><option value="">সব খাত</option>{categoryOptions}</select></label>
        <DateFilters value={range} onChange={setRange}/>
      </div>
      <div className={panel + ' overflow-x-auto print:overflow-visible print:border-0'}>
        <table className="w-full text-left text-xs border-collapse">
          <thead className={headClass}><tr>
            {['ব্যক্তি / প্রতিষ্ঠান / খরচের হিসাব','মোবাইল নম্বর','ঠিকানা','খরচের খাত','মোট খরচ','সর্বশেষ খরচ'].map(name => <th key={name} scope="col" className={th}>{name}</th>)}
            <th className={th + ' print:hidden'} scope="col">ব্যবস্থাপনা ও অ্যাকশন</th>
          </tr></thead>
          <tbody>{loading || !visibleGroups.length ? <tr><td colSpan={7} className="p-8 text-center">{loading ? 'লোড হচ্ছে…' : loadError || 'কোনো খরচের হিসাব পাওয়া যায়নি।'}</td></tr> : visibleGroups.map((group) => <tr key={group.key} className={rowClass}>
            <td className={td + ' min-w-48'}>
              <span className="hidden print:inline">{group.name}</span>
              <button className="text-left font-extrabold text-emerald-800 dark:text-emerald-300 hover:underline" onClick={() => openLedger(group.key)}>{group.name}</button>
              <button className="mt-0.5 block text-left text-[11px] text-slate-600 dark:text-slate-300 hover:underline" onClick={() => openLedger(group.key)}>লেজার স্টেটমেন্ট ও লেনদেন ইতিহাস →</button>
              {!group.account && <span className="block mt-0.5 text-[10px] text-amber-700 dark:text-amber-300">হিসাবে যুক্ত নয় · #{group.rows[0]?.id}</span>}
            </td>
            <td className={td + ' whitespace-nowrap'}>{group.account?.phone || '—'}</td>
            <td className={td}>{group.account?.address || '—'}</td>
            <td className={td}>{label(group.category)}</td>
            <td className={td + ' font-bold whitespace-nowrap'}>{formatBanglaCurrency(sum(group.rows))}</td>
            <td className={td + ' whitespace-nowrap'}>{group.rows[0] ? <>{formatBanglaCurrency(group.rows[0].amount)}<br/>{formatDate(group.rows[0].expense_date)}</> : '—'}</td>
            <td className={td + ' print:hidden'}><div className="flex gap-1.5 whitespace-nowrap">
              <button className={primary} onClick={() => group.account ? openTransaction(group.account) : openAccount(undefined, group.rows[0])}>{group.account ? '+ খরচ যোগ করুন' : '+ হিসাব তৈরি করুন'}</button>
              <button className={button} onClick={() => group.account ? openAccount(group.account) : openTransaction(undefined, group.rows[0])}>সম্পাদনা</button>
              <button className={button + ' text-rose-700 dark:text-rose-400'} onClick={() => {
                if (group.account) startDelete('account', group.account.id, group.name);
                else if (group.rows[0]) startDelete('transaction', group.rows[0].id, group.name);
              }}>মুছুন</button>
            </div></td>
          </tr>)}</tbody>
        </table>
      </div>
    </>}

    {editor && <Modal busy={busy} close={closeEditor} title={editor.kind === 'account'
      ? (editor.fields.id ? 'খরচের হিসাব সম্পাদনা' : 'নতুন খরচের হিসাব')
      : (editor.fields.id ? 'খরচের লেনদেন সম্পাদনা' : 'নতুন খরচ এন্ট্রি')}>
      <form onSubmit={saveEditor} className="space-y-3">
        {editor.kind === 'account' ? (() => {
          const f = editor.fields;
          const update = (patch:Partial<AccountForm>) => setEditor({kind:'account',fields:{...f,...patch}});
          return <>
            <label className="block text-xs font-semibold">ব্যক্তি / প্রতিষ্ঠান / হিসাবের নাম<input className={input} value={f.name} maxLength={160} onChange={e => update({name:e.target.value})} required autoFocus/></label>
            <label className="block text-xs font-semibold">মোবাইল নম্বর (ঐচ্ছিক)<input className={input} type="tel" value={f.phone} maxLength={30} onChange={e => update({phone:e.target.value})}/></label>
            <label className="block text-xs font-semibold">ঠিকানা (ঐচ্ছিক)<input className={input} value={f.address} maxLength={400} onChange={e => update({address:e.target.value})}/></label>
            <label className="block text-xs font-semibold">খরচের খাত<select className={input} value={f.category} onChange={e => update({category:e.target.value as ExpenseCategory})}>{categoryOptions}</select></label>
            <label className="block text-xs font-semibold">সেক্টর<select className={input} value={f.sector} disabled={!!assignAfterCreate || !!f.id && expenses.some(row => row.account_id === f.id)} onChange={e => update({sector:e.target.value as SectorType})}>{sectors.filter(s => activeSector === 'all' || s === activeSector || s === 'general').map(s => <option key={s} value={s}>{getSectorLabel(s)}</option>)}</select></label>
          </>;
        })() : (() => {
          const f = editor.fields;
          const update = (patch:Partial<TransactionForm>) => setEditor({kind:'transaction',fields:{...f,...patch}});
          const account = accountMap.get(Number(f.account));
          const allowedAccounts = f.id ? accounts.filter(a => a.sector === f.sector) : accounts;
          return <>
            <label className="block text-xs font-semibold">প্রাপক / খরচের বিবরণ
              <input className={input} value={f.paidTo} maxLength={160} placeholder="যেমন: গুদাম ভাড়া / করিম মিয়া" autoFocus onChange={e => update({paidTo:e.target.value})}/>
            </label>
            <label className="block text-xs font-semibold">আগের খরচের হিসাব (ঐচ্ছিক)
              <select className={input} value={f.account} onChange={e => chooseAccount(f,e.target.value)}>
                <option value="">{f.id ? 'কোনো হিসাবে যুক্ত নয় (পুরনো রেকর্ড)' : 'হিসাব ছাড়া সরাসরি এন্ট্রি করুন'}</option>
                {f.account && !account && <option value={f.account} disabled>নির্বাচিত হিসাবটি লোড হয়নি</option>}
                {allowedAccounts.map(a => <option key={a.id} value={a.id}>{a.name} · {a.phone ? a.phone + ' · ' : ''}{getSectorLabel(a.sector)} · #{a.id}</option>)}
              </select>
              <span className="mt-1 block text-[11px] font-normal text-[var(--text-secondary)]">আগের কোনো হিসাবের সাথে যুক্ত করতে চাইলে নির্বাচন করুন; না হলে ফাঁকা রাখুন।</span>
              {accountLoadError && <span className="mt-1 block text-[11px] font-normal text-amber-700 dark:text-amber-300">{accountLoadError}</span>}
            </label>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              <label className="block text-xs font-semibold">তারিখ<input className={input} type="date" value={f.expenseDate} required onChange={e => update({expenseDate:e.target.value})}/></label>
              <label className="block text-xs font-semibold">পরিমাণ (৳)<input className={input} value={f.amount} inputMode="decimal" required onChange={e => update({amount:e.target.value})}/></label>
              <label className="block text-xs font-semibold">খরচের খাত<select className={input} value={f.category} onChange={e => update({category:e.target.value as ExpenseCategory})}>{categoryOptions}</select></label>
              <label className="block text-xs font-semibold">পরিশোধের মাধ্যম<select className={input} value={f.paymentMode} onChange={e => update({paymentMode:e.target.value as TransactionForm['paymentMode']})}><option value="CASH">নগদ</option><option value="BANK">ব্যাংক</option></select></label>
            </div>
            {activeSector === 'all' ? (
              <label className="block text-xs font-semibold">খরচের সেক্টর
                <select className={input} value={f.sector} disabled={!!account} onChange={e => update({sector:e.target.value as SectorType})}>
                  {sectors.map(sector => <option key={sector} value={sector}>{getSectorLabel(sector)}</option>)}
                </select>
                <span className="mt-1 block text-[11px] font-normal text-[var(--text-secondary)]">{account ? 'নির্বাচিত হিসাবের সেক্টর অনুসরণ করা হচ্ছে।' : 'সঠিক রিপোর্টের জন্য খরচের সেক্টর নির্বাচন করুন।'}</span>
              </label>
            ) : <p className="text-xs">সেক্টর: {getSectorLabel(f.sector)}</p>}
            <label className="block text-xs font-semibold">বিবরণ / মন্তব্য<textarea className={input} value={f.notes} rows={2} onChange={e => update({notes:e.target.value})}/></label>
          </>;
        })()}
        {error && <p role="alert" className="text-sm text-rose-700 dark:text-rose-400">{error}</p>}
        <div className="flex justify-end gap-2"><button type="button" className={button} disabled={busy} onClick={closeEditor}>বাতিল</button><button type="submit" className={primary} disabled={busy}>{busy ? 'সংরক্ষণ হচ্ছে…' : 'সংরক্ষণ করুন'}</button></div>
      </form>
    </Modal>}
    {deletion && <Modal busy={busy} close={() => { setDeletion(null); setError(''); }} title={deletion.kind === 'account' ? 'খরচের হিসাব মুছবেন?' : 'খরচের লেনদেন মুছবেন?'}>
      <p className="text-sm"><strong>{deletion.name}</strong> মুছে ফেলার আগে নিশ্চিত করুন। {deletion.kind === 'account' ? 'এই হিসাবে লেনদেনের ইতিহাস থাকলে হিসাবটি মোছা যাবে না।' : 'এই লেনদেনের পরিমাণ সক্রিয় হিসাব থেকে বাদ যাবে।'}</p>
      {error && <p role="alert" className="mt-2 text-sm text-rose-700 dark:text-rose-400">{error}</p>}
      <div className="mt-4 flex justify-end gap-2"><button className={button} disabled={busy} onClick={() => setDeletion(null)} autoFocus>বাতিল</button><button className={button + ' bg-rose-700 text-white hover:bg-rose-600'} disabled={busy} onClick={deleteSelected}>{busy ? 'মোছা হচ্ছে…' : 'নিশ্চিতভাবে মুছুন'}</button></div>
    </Modal>}
  </div>;
};
