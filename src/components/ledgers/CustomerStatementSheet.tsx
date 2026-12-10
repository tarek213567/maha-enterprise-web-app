import { Fragment } from 'react';
import type { LedgerEntry } from '../../types';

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

const cell = 'sheet-cell';
const numCell = cell + ' sheet-number';
const fmt = (value: number) => value.toLocaleString('en-US', { minimumFractionDigits: 1, maximumFractionDigits: 2 });
const date = (row?: LedgerEntry) => {
  const d = row?.entry_date?.match(/^(\d{4})-(\d{2})-(\d{2})/);
  return d ? `${Number(d[2])}/${Number(d[3])}/${d[1]}` : '—';
};
const headers = ['তারিখ','মাধ্যম','টাকা','তারিখ','ধরন','পরিমাণ','দর','টাকা'];
const shades = ['deposit-date','method','deposit-amount','expense-date','type','qty','rate','expense-amount'];
const widths = [14.8, 6.7, 16, 14.2, 10.9, 8.5, 9.7, 19.2];


export function CustomerStatementSheet({ customerName, data, loading, onEdit }: {
  customerName: string;
  data: CustomerStatementAmounts | null;
  loading: boolean;
  onEdit: (row: EditableStatementRow) => void;
}) {
  if (loading || !data) return <p role="status" className="p-5 text-center text-sm">{loading ? 'স্টেটমেন্ট লোড হচ্ছে…' : 'স্টেটমেন্ট লোড করা যায়নি।'}</p>;
  const { payments, invoices, sales, openingDue, totalInflow, totalInvoices, netDue } = data;
  const right: (EditableStatementRow | null)[] = openingDue ? [null, ...invoices] : invoices;
  const rows = Math.max(payments.length, right.length);
  const edit = (row: EditableStatementRow) => row.statement_can_edit !== true ? null : (
    <button type="button" onClick={() => onEdit(row)} className="sheet-edit block mx-auto print:hidden" aria-label={`সম্পাদনা করুন: ${row.reference_no || row.description || row.id}`}>এডিট</button>
  );
  return (
    <section aria-label="জমা ও কেনাকাটা" className="maha-excel-sheet">
      <div className="maha-excel-sheet__scroll" tabIndex={0} aria-label="স্টেটমেন্ট ছক">
        <table aria-label="গ্রাহকের লেজার স্টেটমেন্ট">
          <colgroup>{widths.map((width, i) => <col key={i} style={{width: width + '%'}} />)}</colgroup>
          <thead>
            <tr><th className={cell + ' sheet-name'} colSpan={8}>{customerName}</th></tr>
            <tr>
              <th className={cell + ' sheet-deposit'} scope="colgroup" colSpan={3}>জমা</th>
              <th className={cell + ' sheet-expense'} scope="colgroup" colSpan={5}>খরচ</th>
            </tr>
            <tr>
              {headers.map((label, index) => <th scope="col" key={index} className={cell + ' sheet-' + shades[index]}>{label}</th>)}
            </tr>
          </thead>
          <tbody>
            {rows === 0 && <tr><td className={cell + ' p-2'} colSpan={8}>কোনো লেনদেন নেই।</td></tr>}
            {Array.from({length:rows}, (_, i) => {
              const payment = payments[i];
              const bill = right[i];
              const lines = bill?.transaction_type === 'SALE' && bill.reference_no
                ? sales.filter(s => isInvoiceLine(bill.reference_no!, s.invoice_no)).sort((a,b) => (a.id ?? 0) - (b.id ?? 0)) : [];
              const isOpening = bill === null;
              const paymentLabel = payment?.statement_payment_mode === 'BANK' ? 'ব্যাংক' : payment?.statement_payment_mode === 'CASH' ? 'নগদ' : payment?.description || 'জমা';
              return <tr key={`${payment?.id ?? 'p'}-${bill?.id ?? (isOpening ? 'opening' : i)}`} className="print:break-inside-avoid">
                {payment ? <>
                  <td className={cell + ' sheet-date'}>{date(payment)}</td>
                  <td className={cell} title={[payment.reference_no,payment.description,payment.notes].filter(Boolean).join(' • ')}>{paymentLabel}{edit(payment)}</td>
                  <td className={numCell}>{fmt(payment.credit)}</td>
                </> : <><td className={cell}/><td className={cell}/><td className={cell}/></>}
                {bill ? <>
                  <td className={cell + ' sheet-date'}>{date(bill)}</td>
                  <td className={cell} title={[bill.reference_no,bill.description,bill.notes].filter(Boolean).join(' • ')}>{lines.length ? lines.map((line, j) => <Fragment key={line.id ?? j}>{j > 0 && <br/>}{line.commodity_name || line.commodity_name_bn || 'শস্য'}</Fragment>) : bill.description || 'চালান'}
                    {payment?.id !== bill.id && edit(bill)}
                  </td>
                  <td className={numCell}>{lines.length ? lines.map((line, j) => <div key={line.id ?? j}>{line.net_weight_mon != null ? line.net_weight_mon : '—'}</div>) : '—'}</td>
                  <td className={numCell}>{lines.length ? lines.map((line, j) => <div key={line.id ?? j}>{line.rate_per_mon != null ? line.rate_per_mon : '—'}</div>) : '—'}</td>
                  <td className={numCell}>{fmt(bill.debit)}</td>
                </> : isOpening ? <>
                  <td className={cell}>—</td><td className={cell}>প্রারম্ভিক জের</td><td className={numCell}>—</td><td className={numCell}>—</td><td className={numCell}>{fmt(openingDue)}</td>
                </> : <><td className={cell}/><td className={cell}/><td className={cell}/><td className={cell}/><td className={cell}/></>}
              </tr>;
            })}
            {Array.from({length: Math.max(0, 32 - Math.max(rows, 1))}, (_, i) => <tr key={`blank-${i}`} className="sheet-empty" aria-hidden="true">
              {widths.map((_, j) => <td key={j} className={j === 7 ? numCell : cell}>{j === 7 ? '–' : ''}</td>)}
            </tr>)}
          </tbody>
          <tfoot>
            <tr><th className={cell} scope="row" colSpan={2}>মোট জমা</th><td className={numCell}>{fmt(totalInflow)}</td><th className={cell} colSpan={4}>মোট খরচ</th><td className={numCell}>{fmt(totalInvoices + openingDue)}</td></tr>
            <tr><th className={cell} scope="row" colSpan={6}>{netDue < 0 ? 'অগ্রিম জমা' : 'অবঃ টাকা'}</th><td className={numCell} colSpan={2}>{netDue > 0 ? `(${fmt(netDue)})` : fmt(Math.abs(netDue))}</td></tr>
          </tfoot>
        </table>
      </div>
    </section>
  );
}
