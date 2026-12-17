import type { LedgerEntry, Party } from '../../types';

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
  truck_no?: string;
  vehicle_no?: string;
  is_deleted?: number;
  is_test_draft?: number;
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
const money = new Intl.NumberFormat('en-US', { useGrouping: false, maximumFractionDigits: 3 });
const quantity = new Intl.NumberFormat('en-US', { useGrouping: false, maximumFractionDigits: 6 });
const date = (row: LedgerEntry) => {
  const d = row.entry_date?.match(/^(\d{4})-(\d{2})-(\d{2})/);
  return d ? `${Number(d[3])}/${Number(d[2])}/${d[1].slice(-2)}` : row.entry_date || '—';
};
const headers = ['তারিখ', 'মাধ্যম', 'টাকা', 'তারিখ', 'মাধ্যম', 'পরিমাণ', 'দর', 'টাকা'];
const widths = [10.75, 9.75, 15.25, 13, 13.75, 12, 10, 15.5];

const numeric = (value: number | null | undefined) =>
  value != null && Number.isFinite(Number(value)) ? quantity.format(value) : '—';

export function CustomerStatementSheet({ customer, data, loading, onEdit }: {
  customer: Pick<Party, 'id' | 'name' | 'address'>;
  data: CustomerStatementAmounts | null;
  loading: boolean;
  onEdit: (row: EditableStatementRow) => void;
}) {
  const { payments = [], invoices = [], sales = [], openingDue = 0, totalInflow = 0, totalInvoices = 0, netDue = 0 } = data ?? {};
  const activeSales = sales.filter(s => !Number(s.is_deleted) && !Number(s.is_test_draft));
  const bills = invoices.map(row => ({
    row,
    lines: row.transaction_type === 'SALE' && row.reference_no
      ? activeSales.filter(s => isInvoiceLine(row.reference_no!, s.invoice_no)).sort((a,b) => (a.id ?? 0) - (b.id ?? 0))
      : [],
  }));
  const expenseRows = openingDue ? [null, ...bills] : bills;
  const rows = Math.max(payments.length, expenseRows.length);
  const totalWeight = bills.reduce((sum, bill) => sum + bill.lines.reduce((weight, line) => weight + (Number(line.net_weight_mon) || 0), 0), 0);
  const hasWeight = bills.some(bill => bill.lines.some(line => line.net_weight_mon != null && Number.isFinite(Number(line.net_weight_mon))));
  const edit = (row: EditableStatementRow) => row.statement_can_edit !== true ? null : (
    <button type="button" onClick={() => onEdit(row)} className="sheet-edit print:hidden" aria-label={`সম্পাদনা করুন: ${row.reference_no || row.description || row.id}`}>এডিট</button>
  );
  return (
    <section aria-label="জমা ও খরচ" className="maha-excel-sheet">
      <div className="maha-excel-sheet__scroll" tabIndex={0} role="region" aria-label="স্টেটমেন্ট ছক">
        <table aria-label="গ্রাহকের লেজার স্টেটমেন্ট">
          <colgroup>{widths.slice(0, 3).map((width, i) => <col key={i} style={{width: width + '%'}} />)}</colgroup>
          <colgroup>{widths.slice(3).map((width, i) => <col key={i} style={{width: width + '%'}} />)}</colgroup>
          <colgroup><col className="sheet-index-col" /></colgroup>
          <thead>
            <tr>
              <th className={cell + ' sheet-name'} colSpan={8}>
                <div className="sheet-title">{customer.name}</div>
                {customer.address?.trim() && <div className="sheet-address">{customer.address}</div>}
                <div className="sheet-account">খতিয়ান নং: {customer.id}</div>
              </th>
              <td className="sheet-index" rowSpan={3} aria-label="খরচের ক্রম" />
            </tr>
            <tr className="sheet-groups">
              <th className={cell} colSpan={3} scope="colgroup">জমা</th>
              <th className={cell} colSpan={5} scope="colgroup">খরচ</th>
            </tr>
            <tr className="sheet-labels">
              {headers.map((label, i) => <th scope="col" key={i} className={cell}>{label}</th>)}
            </tr>
          </thead>
          {loading || !data ? (
            <tbody><tr><td colSpan={8} className={cell}><span role="status">{loading ? 'স্টেটমেন্ট লোড হচ্ছে…' : 'স্টেটমেন্ট লোড করা যায়নি।'}</span></td><td className="sheet-index"/></tr></tbody>
          ) : <>
            <tbody>
              {rows === 0 && <tr><td className={cell} colSpan={8}>কোনো লেনদেন নেই।</td><td className="sheet-index"/></tr>}
              {Array.from({length:rows}, (_, i) => {
                const payment = payments[i];
                const expense = expenseRows[i];
                const bill = expense?.row;
                const lines = expense?.lines ?? [];
                const isOpening = expense === null;
                const references = [...new Set(lines.map(line => line.truck_no?.trim() || line.vehicle_no?.trim() || bill?.reference_no?.trim() || line.invoice_no?.trim()).filter(Boolean))];
                const expenseLabel = references.join(' / ') || bill?.reference_no || bill?.description || 'চালান';
                const mode = payment?.statement_payment_mode === 'BANK' ? 'ব্যাংক' : payment?.statement_payment_mode === 'CASH' ? 'নগদ' : '';
                const paymentLabel = mode === 'ব্যাংক' && payment?.description && !payment.reference_no
                  ? payment.description : mode || payment?.description || payment?.reference_no || 'জমা';
                return <tr key={`${payment?.id ?? 'p'}-${bill?.id ?? (isOpening ? 'opening' : i)}`} className="print:break-inside-avoid">
                  {payment ? <>
                    <td className={cell + ' sheet-date'}>{date(payment)}</td>
                    <td className={cell} title={[mode, payment.reference_no, payment.description, payment.notes].filter(Boolean).join(' • ')}>{paymentLabel}{edit(payment)}</td>
                    <td className={numCell}>{money.format(payment.credit)}</td>
                  </> : <><td className={cell}/><td className={cell}/><td className={cell}/></>}
                  {bill ? <>
                    <td className={cell + ' sheet-date'}>{date(bill)}</td>
                    <td className={cell} title={[bill.reference_no, bill.description, bill.notes, ...lines.map(line => line.commodity_name || line.commodity_name_bn)].filter(Boolean).join(' • ')}>{expenseLabel}
                      {payment?.id !== bill.id && edit(bill)}
                    </td>
                    <td className={numCell}>{lines.length ? lines.map((line, j) => <div key={line.id ?? j}>{numeric(line.net_weight_mon)}</div>) : '—'}</td>
                    <td className={numCell}>{lines.length ? lines.map((line, j) => <div key={line.id ?? j}>{numeric(line.rate_per_mon)}</div>) : '—'}</td>
                    <td className={numCell}>{money.format(bill.debit)}</td>
                  </> : isOpening ? <>
                    <td className={cell}>—</td><td className={cell}>প্রারম্ভিক জের</td><td className={numCell}>—</td><td className={numCell}>—</td><td className={numCell}>{money.format(openingDue)}</td>
                  </> : <><td className={cell}/><td className={cell}/><td className={cell}/><td className={cell}/><td className={cell}/></>}
                  <td className="sheet-index">{bill ? i + (openingDue ? 0 : 1) : ''}</td>
                </tr>;
              })}
            </tbody>
            <tfoot>
              <tr>
                <th className={cell + ' sheet-left'} scope="row">মোট জমা</th>
                <td className={numCell} colSpan={2}>{money.format(totalInflow)}</td>
                <th className={cell} colSpan={2}>মোট খরচ</th>
                <td className={numCell} aria-label="মোট পরিমাণ">{hasWeight ? quantity.format(totalWeight) : '—'}</td>
                <th className={cell}>মোট টাকা</th>
                <td className={numCell}>{money.format(totalInvoices + openingDue)}</td>
                <td className="sheet-index"/>
              </tr>
              <tr>
                <th className={cell} scope="row" colSpan={3}>অবঃ জমা</th>
                <td className={numCell} colSpan={5}>{netDue > 0 ? `(${money.format(netDue)})` : money.format(Math.abs(netDue))}</td>
                <td className="sheet-index"/>
              </tr>
            </tfoot>
          </>}
        </table>
      </div>
    </section>
  );
}
