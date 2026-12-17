import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = path => readFileSync(new URL(path, import.meta.url), 'utf8');
const api = read('../src/services/api.ts');
const dashboard = read('../src/components/dashboard/DashboardView.tsx');
const worker = read('../cloudflare-worker/src/index.js');
const ledger = read('../cloudflare-worker/src/verifiedLedger.js');
const expenseLedger = read('../cloudflare-worker/src/expenseLedger.js');
const electronServer = read('../electron/server.ts');
const electronDb = read('../electron/db/database.ts');
const electronMain = read('../electron/main.ts');
const pinOverlay = read('../src/components/security/PinLockOverlay.tsx');
const privateCloud = read('../electron/services/privateCloud.ts');
const pnlView = read('../src/components/reports/PnLView.tsx');
const dateUtil = read('../src/utils/banglaDate.ts');
const dateSensitiveFiles = [
  '../src/components/sales/SaleForm.tsx',
  '../src/components/purchases/PurchaseForm.tsx',
  '../src/components/sales/SalesView.tsx',
  '../src/components/stock/StockAdjustmentModal.tsx',
  '../src/components/ledgers/PartyLedgerView.tsx',
  '../src/components/creditors/CreditorLedgerView.tsx',
  '../src/components/purchases/PurchasesView.tsx',
  '../src/components/cashbook/DailyCashbookView.tsx',
  '../src/components/notebook/NotebookView.tsx',
  '../src/utils/smartExcelParser.ts',
  '../src/services/excelBackupService.ts',
].map(read);

assert.match(api, /const isDevelopmentMockMode[\s\S]*?import\.meta\.env\.DEV/);
assert.match(api, /if \(!isDevelopmentMockMode\(\)\) throw error;/);
assert.doesNotMatch(dashboard, /6250|221000|4820|4800/);
assert.match(dashboard, /todayTotalSale === null \? '—'/);
assert.match(dashboard, /dashboardError/);
assert.match(worker, /!isPinAuthorized\(incomingPin, activePin\)/);
assert.match(worker, /const databaseReady = Boolean\(db\)/);
assert.doesNotMatch(ledger, /\.catch\(\(\) => \(\{ results: \[\] \}\)\)/);
assert.doesNotMatch(ledger, /\.catch\(\(\) => \(\{ inf: 0, outf: 0 \}\)\)/);
assert.doesNotMatch(ledger, /\.catch\(\(\) => \(\{ today_in: 0, today_out: 0 \}\)\)/);
assert.match(worker, /getBstDateString\(\)/);
assert.doesNotMatch(worker, /new Date\(\)\.toISOString\(\)\.split\('T'\)\[0\]/);
assert.match(expenseLedger, /getBstDateString\(\)/);
assert.doesNotMatch(expenseLedger, /new Date\(\)\.toISOString\(\)\.slice\(0,10\)/);
assert.match(electronServer, /getBstDateString\(\)/);
assert.doesNotMatch(electronServer, /\|\|\s*['"]5555['"]/);
assert.doesNotMatch(electronServer, /parsedUrl\.query\.pin/);
assert.match(electronServer, /checkLocalPinRateLimit/);
assert.match(electronMain, /auth:setupPin/);
assert.match(pinOverlay, /প্রথমবারের জন্য নতুন ৪ সংখ্যার PIN সেট করুন/);
assert.match(privateCloud, /process\.env\.MAHA_TELEGRAM_BOT_TOKEN/);
assert.doesNotMatch(privateCloud, /\d{8,}:[A-Za-z0-9_-]{20,}/);
assert.match(electronDb, /getBstDateString\(\)/);
assert.match(pnlView, /getBstDateString\(\)/);
assert.match(pnlView, /loadError/);
assert.doesNotMatch(pnlView, /expenses\.getAll\(undefined, activeSector\)\.catch\(\(\) => \[\]\)/);
assert.match(dateUtil, /timeZone: 'Asia\/Dhaka'/);
for (const source of dateSensitiveFiles) {
  assert.match(source, /getBstDateString/);
  assert.doesNotMatch(source, /toISOString\(\)\.split\('T'\)\[0\]/);
}

console.log('Production reliability regression checks passed: fail-closed auth, no mock accounting fallbacks, no demo dashboard values, visible D1/P&L errors, and Asia/Dhaka business dates.');
