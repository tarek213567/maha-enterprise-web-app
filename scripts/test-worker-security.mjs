import assert from 'node:assert/strict';
import { isPinAuthorized } from '../cloudflare-worker/src/security.js';

assert.equal(isPinAuthorized('', '1234'), false, 'missing request PIN must be rejected');
assert.equal(isPinAuthorized(null, '1234'), false, 'null request PIN must be rejected');
assert.equal(isPinAuthorized('0000', '1234'), false, 'incorrect PIN must be rejected');
assert.equal(isPinAuthorized('1234', ''), false, 'unconfigured PIN must fail closed');
assert.equal(isPinAuthorized('1234', null), false, 'missing stored PIN must fail closed');
assert.equal(isPinAuthorized('1234', '1234'), true, 'matching PIN must be accepted');

console.log('Worker authorization audit passed: missing, invalid, and unconfigured PINs fail closed.');
