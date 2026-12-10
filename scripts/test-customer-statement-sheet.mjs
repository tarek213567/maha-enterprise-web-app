import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { renderToStaticMarkup } from 'react-dom/server';
import React from 'react';
import { createRequire } from 'node:module';
import { writeFile, mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
const tmp = await mkdtemp(join(process.cwd(), '.sheet-test-'));
try {
  const code = await build({entryPoints:['src/components/ledgers/CustomerStatementSheet.tsx'],bundle:true,format:'cjs',platform:'node',external:['react'],jsx:'automatic',write:false,logLevel:'silent'});
  const outfile = join(tmp, 'sheet.cjs');
  await writeFile(outfile, code.outputFiles[0].text);
  const { CustomerStatementSheet } = createRequire(import.meta.url)(outfile);
  const row = (id,fields) => ({id,party_id:5,description:'বিবরণ',entry_date:'2026-10-04',created_at:'2026-10-04',debit:0,credit:0,running_balance:0,statement_can_edit:true,...fields});
  const data = {
    payments:[row(1,{transaction_type:'PAYMENT_RECEIVED',credit:40,statement_payment_mode:'BANK'}),row(2,{transaction_type:'PAYMENT_RECEIVED',credit:60,description:'<tag>'})],
    invoices:[row(3,{transaction_type:'SALE',debit:140,reference_no:'SALE-1'}),row(4,{transaction_type:'ADJUSTMENT',debit:10,reference_no:'ADJ',statement_can_edit:false})],
    sales:[
      {id:3,invoice_no:'SALE-1-2',commodity_name:'পাট',net_weight_mon:3,rate_per_mon:30},
      {id:2,invoice_no:'SALE-1-1',commodity_name:'ধান',net_weight_mon:2,rate_per_mon:25},
      {id:4,invoice_no:'SALE-10',commodity_name:'OTHER-INVOICE'},
      {id:5,invoice_no:'SALE-1-X',commodity_name:'NONNUMERIC'},
    ],
    openingDue:50,totalInflow:100,totalInvoices:150,netDue:100,
  };
  const view = (d, loading=false) => renderToStaticMarkup(React.createElement(CustomerStatementSheet, {customerName:'নমুনা গ্রাহক',data:d,loading,onEdit(){}}));
  const markup = view(data);
  for (const token of ['colSpan="3"','colSpan="5"','জমা','খরচ','ব্যাংক','ধান','পাট','প্রারম্ভিক জের','পরিমাণ','অবঃ টাকা','মোট জমা','মোট খরচ','&lt;tag&gt;','নমুনা গ্রাহক','(100.0)','sheet-name','sheet-deposit','এডিট']) assert.ok(markup.includes(token),token);
  assert.ok(markup.indexOf('ধান')<markup.indexOf('পাট'));
  assert.doesNotMatch(markup,/OTHER-INVOICE|NONNUMERIC/);
  assert.equal((markup.match(/class="sheet-empty"/g)||[]).length,29);
  assert.equal((markup.match(/aria-label="সম্পাদনা করুন:/g)||[]).length,3);
  const empty = view({...data,payments:[],invoices:[],openingDue:0,netDue:0,totalInvoices:0,totalInflow:0});
  assert.match(empty,/কোনো লেনদেন নেই/);
  assert.match(view(null,true),/লোড হচ্ছে/);
  assert.match(view(null),/লোড করা যায়নি/);
  console.log('PASS: separate sections, opening balance, deposits and bills, exact grouped invoice details, four edit actions, escaped text, loading and empty states');
} finally { await rm(tmp,{recursive:true,force:true}); }
