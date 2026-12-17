/**
 * Fail-closed PIN authorization for protected Worker API routes.
 * The caller must normalize both values before comparing them.
 */
export function isPinAuthorized(incomingPin, activePin) {
  return typeof incomingPin === 'string'
    && incomingPin.length > 0
    && typeof activePin === 'string'
    && activePin.length > 0
    && incomingPin === activePin;
}

const PIN_ATTEMPT_WINDOW_MS = 60_000;
const PIN_ATTEMPT_LIMIT = 5;
const PIN_LOCKOUT_MS = 5 * 60_000;

async function rateLimitKey(request) {
  // CF-Connecting-IP is set by Cloudflare. Do not trust arbitrary X-Forwarded-For values.
  const address = request.headers.get('CF-Connecting-IP') || 'local-development';
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(address));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

export async function checkPinAttemptLimit(db, request, now = Date.now()) {
  if (!db) return { key: null, blocked: false, retryAfterSeconds: 0 };
  const key = await rateLimitKey(request);
  const row = await db.prepare(
    'SELECT attempts, blocked_until FROM auth_rate_limits WHERE ip_hash = ?'
  ).bind(key).first();
  const blockedUntil = Number(row?.blocked_until || 0);
  return {
    key,
    attempts: Number(row?.attempts || 0),
    blocked: blockedUntil > now,
    retryAfterSeconds: blockedUntil > now ? Math.ceil((blockedUntil - now) / 1000) : 0,
  };
}

export async function recordPinAttempt(db, key, valid, now = Date.now()) {
  if (!db || !key) return { blocked: false, retryAfterSeconds: 0 };
  if (valid) {
    await db.prepare('DELETE FROM auth_rate_limits WHERE ip_hash = ?').bind(key).run();
    return { blocked: false, retryAfterSeconds: 0 };
  }

  await db.prepare(`
    INSERT INTO auth_rate_limits (ip_hash, window_start, attempts, blocked_until, updated_at)
    VALUES (?, ?, 1, 0, CURRENT_TIMESTAMP)
    ON CONFLICT(ip_hash) DO UPDATE SET
      attempts = CASE
        WHEN excluded.window_start - auth_rate_limits.window_start >= ? THEN 1
        ELSE auth_rate_limits.attempts + 1
      END,
      window_start = CASE
        WHEN excluded.window_start - auth_rate_limits.window_start >= ? THEN excluded.window_start
        ELSE auth_rate_limits.window_start
      END,
      blocked_until = CASE
        WHEN excluded.window_start - auth_rate_limits.window_start >= ? THEN 0
        WHEN auth_rate_limits.attempts + 1 >= ? THEN excluded.window_start + ?
        ELSE auth_rate_limits.blocked_until
      END,
      updated_at = CURRENT_TIMESTAMP
  `).bind(
    key, now,
    PIN_ATTEMPT_WINDOW_MS,
    PIN_ATTEMPT_WINDOW_MS,
    PIN_ATTEMPT_WINDOW_MS,
    PIN_ATTEMPT_LIMIT,
    PIN_LOCKOUT_MS
  ).run();

  const row = await db.prepare(
    'SELECT blocked_until FROM auth_rate_limits WHERE ip_hash = ?'
  ).bind(key).first();
  const blockedUntil = Number(row?.blocked_until || 0);
  return {
    blocked: blockedUntil > now,
    retryAfterSeconds: blockedUntil > now ? Math.ceil((blockedUntil - now) / 1000) : 0,
  };
}
