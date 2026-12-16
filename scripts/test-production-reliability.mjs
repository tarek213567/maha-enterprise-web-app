import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = path => readFileSync(new URL(path, import.meta.url), 'utf8');
const api = read('../src/services/api.ts');
const dashboard = read('../src/components/dashboard/DashboardView.tsx');
const worker = read('../cloudflare-worker/src/index.js');
const ledger = read('../cloudflare-worker/src/verifiedLedger.js');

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

console.log('Production reliability regression checks passed: no mock accounting fallback, no demo dashboard values, fail-closed auth, and visible D1 ledger errors.');
