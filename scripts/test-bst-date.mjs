import assert from 'node:assert/strict';
import { getBstDateString } from '../cloudflare-worker/src/verifiedLedger.js';

// 00:30 Bangladesh time on 17 Dec is still 16 Dec in UTC.
assert.equal(getBstDateString(new Date('2026-12-16T18:30:00.000Z')), '2026-12-17');
assert.equal(getBstDateString(new Date('2026-12-17T17:59:59.000Z')), '2026-12-17');
assert.equal(getBstDateString(new Date('2026-12-17T18:00:00.000Z')), '2026-12-18');

console.log('Bangladesh business-date boundary tests passed (Asia/Dhaka UTC+6).');
