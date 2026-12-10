import { Fragment } from 'react';
import type { LedgerEntry } from '../../types';
import { formatDate, formatTakaBn, toBnDigits } from '../../utils/bengaliNumbers';

export type EditableStatementRow = LedgerEntry & {
  statement_can_edit?: boolean;
  statement_can_edit_receipt?: boolean;
  statement_payment_mode?: 'CASH' | 'BANK' | null;
};
type SaleLine = {
  id?: number;
  invoice_no?: string;
  commodity_name?: string;
  commodity_name_bn?: string;
  net_weight_mon?: number;
  rate_per_mon?: number;
};
export type CustomerStatementAmounts = {
  payments: EditableStatementRow[];
  invoices: EditableStatementRow[];
  sales: SaleLine[];
  totalInflow: number;
  totalInvoices: number;
  openingDue: number;
  netDue: number;
};

function isInvoiceLine(ref: string, invoice?: string) {
  return invoice === ref || (invoice?.startsWith(ref + '-') && /^[1-9]\d*$/.test(invoice.slice(ref.length + 1)));
}

const cell = 'border border-slate-300 dark:border-slate-700 px-2 py-1.5 align-top';
const numCell = cell + ' text-right tabular-nums whitespace-nowrap';
const fmt = (value: number) => formatTakaBn(value, true);
const date = (row?: LedgerEntry) => row?.entry_date ? formatDate(row.entry_date) : '—';

export function CustomerStatementSheet({ data, loading, onEdit }: {
  data: CustomerStatementAmounts | null;
  loading: boolean;
  onEdit: (row: EditableStatementRow) => void;
}) {
  if (loading || !data) return <p role="status" className="p-5 text-center text-sm">{loading ? 'স্টেটমেন্ট লোড হচ্ছে…' : 'স্টেটমেন্ট লোড করা যায়নি।'}</p>;
  const { payments, invoices, sales, openingDue, totalInflow, totalInvoices, netDue } = data;
  const right: (EditableStatementRow | null)[] = openingDue ? [null, ...invoices] : invoices;
  const rows = Math.max(payments.length, right.length);
  const edit = (row: EditableStatementRow) => row.statement_can_edit !== true ? null : (
    <button type="button" onClick={() => onEdit(row)} className="mt-1 rounded px-1 py-0.5 text-[10px] font-bold text-blue-700 underline hover:bg-blue-100 dark:text-sky-300 dark:hover:bg-sky-900 print:hidden" aria-label={`সম্পাদনা করুন: ${row.reference_no || row.description || row.id}`}>এডিট</button>
  );
  return (
    <section aria-label="জমা ও কেনাকাটা" className="rounded-xl border border-slate-300 bg-white text-slate-950 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100">
      <p className="px-2 pt-2 text-[11px] text-slate-500 sm:hidden print:hidden">সব কলাম দেখতে ছকটি ডানে-বামে সরান।</p>
      <div className="overflow-x-auto print:overflow-visible" tabIndex={0} aria-label="স্টেটমেন্ট ছক">
        <table className="w-full min-w-[535px] border-collapse text-[11px] sm:text-xs print:min-w-0" aria-label="গ্রাহকের লেজার স্টেটমেন্ট">
          <thead>
            <tr className="text-center text-white print:text-black">
              <th className={cell + ' bg-emerald-700 print:bg-slate-100'} scope="colgroup" colSpan={3}>জমা</th>
              <th className={cell + ' bg-slate-700 print:bg-slate-100'} scope="colgroup" colSpan={5}>খরচ / কেনাকাটা</th>
            </tr>
            <tr className="bg-slate-100 text-left dark:bg-slate-800">
              {['তারিখ','মাধ্যম','টাকা','তারিখ','ধরন','পরিমাণ','দর','টাকা'].map((label, index) => <th scope="col" key={index} className={cell + (index === 2 || index > 4 ? ' text-right' : '')}>{label}</th>)}
            </tr>
          </thead>
          <tbody>
            {rows === 0 && <tr><td className={cell + ' p-5 text-center'} colSpan={8}>কোনো লেনদেন নেই।</td></tr>}
            {Array.from({length:rows}, (_, i) => {
              const payment = payments[i];
              const bill = right[i];
              const lines = bill?.transaction_type === 'SALE' && bill.reference_no
                ? sales.filter(s => isInvoiceLine(bill.reference_no!, s.invoice_no)).sort((a,b) => (a.id ?? 0) - (b.id ?? 0)) : [];
              const isOpening = bill === null;
              const paymentLabel = payment?.statement_payment_mode === 'BANK' ? 'ব্যাংক' : payment?.statement_payment_mode === 'CASH' ? 'নগদ' : payment?.description || 'জমা';
              return <tr key={`${payment?.id ?? 'p'}-${bill?.id ?? (isOpening ? 'opening' : i)}`} className="odd:bg-slate-50 dark:odd:bg-slate-900/50 print:break-inside-avoid">
                {payment ? <>
                  <td className={cell + ' whitespace-nowrap'}>{date(payment)}</td>
                  <td className={cell}>{paymentLabel}{payment?.statement_payment_mode && payment.description && <small className="block break-words text-slate-500">{payment.description}</small>}{payment.reference_no && <small className="block break-all text-slate-500">{payment.reference_no}</small>}{payment.notes && <small className="block break-words text-slate-500">{payment.notes}</small>}{edit(payment)}</td>
                  <td className={numCell}>{fmt(payment.credit)}</td>
                </> : <><td className={cell}/><td className={cell}/><td className={cell}/></>}
                {bill ? <>
                  <td className={cell + ' whitespace-nowrap'}>{date(bill)}</td>
                  <td className={cell}>{lines.length ? lines.map((line, j) => <Fragment key={line.id ?? j}>{j > 0 && <br/>}{line.commodity_name || line.commodity_name_bn || 'শস্য'}</Fragment>) : bill.description || 'চালান'}
                    {bill.reference_no && <small className="block break-all text-slate-500">{bill.reference_no}</small>}
                    {lines.length > 0 && bill.description && <small className="block break-words text-slate-500">{bill.description}</small>}
                    {bill.notes && <small className="block break-words text-slate-500">{bill.notes}</small>}{payment?.id !== bill.id && edit(bill)}
                  </td>
                  <td className={numCell}>{lines.length ? lines.map((line, j) => <div key={line.id ?? j}>{line.net_weight_mon != null ? `${toBnDigits(line.net_weight_mon)} মণ` : '—'}</div>) : '—'}</td>
                  <td className={numCell}>{lines.length ? lines.map((line, j) => <div key={line.id ?? j}>{line.rate_per_mon != null ? fmt(line.rate_per_mon) : '—'}</div>) : '—'}</td>
                  <td className={numCell}>{fmt(bill.debit)}</td>
                </> : isOpening ? <>
                  <td className={cell}>—</td><td className={cell}>প্রারম্ভিক জের</td><td className={numCell}>—</td><td className={numCell}>—</td><td className={numCell}>{fmt(openingDue)}</td>
                </> : <><td className={cell}/><td className={cell}/><td className={cell}/><td className={cell}/><td className={cell}/></>}
              </tr>;
            })}
          </tbody>
          <tfoot className="bg-amber-50 font-bold dark:bg-amber-950/50">
            <tr><th className={cell} scope="row" colSpan={2}>মোট জমা</th><td className={numCell}>{fmt(totalInflow)}</td><th className={cell} colSpan={4}>মোট খরচ / কেনাকাটা</th><td className={numCell}>{fmt(totalInvoices + openingDue)}</td></tr>
            <tr><th className={cell} scope="row" colSpan={6}>{netDue < 0 ? 'অগ্রিম জমা' : 'অবশিষ্ট বকেয়া'}</th><td className={numCell} colSpan={2}>{fmt(Math.abs(netDue))}</td></tr>
          </tfoot>
        </table>
      </div>
    </section>
  );
}
