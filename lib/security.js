const crypto = require('crypto');

const LOGIN_WINDOW_MS = 15 * 60 * 1000; // 15 minutes
const LOGIN_MAX_ATTEMPTS = 7;

// In-memory sliding window map: key -> number[] (timestamps)
const loginAttempts = new Map();

function constantTimeEqual(a, b) {
  const bufA = crypto.createHash('sha256').update(String(a ?? '')).digest();
  const bufB = crypto.createHash('sha256').update(String(b ?? '')).digest();
  return crypto.timingSafeEqual(bufA, bufB);
}

function hashPassword(password) {
  const plain = String(password || '');
  if (!plain) throw new Error('Password cannot be empty.');
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(plain, salt, 64, { N: 16384, r: 8, p: 1 }).toString('hex');
  return `scrypt$16384$8$1$${salt}$${derived}`;
}

function verifyPassword(password, storedHash) {
  const plain = String(password ?? '');
  const hashStr = String(storedHash ?? '');
  if (!plain || !hashStr) return false;

  if (!hashStr.startsWith('scrypt$')) {
    return false;
  }

  const parts = hashStr.split('$');
  if (parts.length !== 6) return false;

  const N = Number(parts[1]);
  const r = Number(parts[2]);
  const p = Number(parts[3]);
  const salt = parts[4];
  const expectedHex = parts[5];

  if (!Number.isFinite(N) || !Number.isFinite(r) || !Number.isFinite(p) || !salt || !expectedHex) {
    return false;
  }

  try {
    const derived = crypto.scryptSync(plain, salt, 64, { N, r, p });
    const expected = Buffer.from(expectedHex, 'hex');
    if (derived.length !== expected.length) return false;
    return crypto.timingSafeEqual(derived, expected);
  } catch {
    return false;
  }
}

function getClientIp(request) {
  const xff = request?.headers?.get ? request.headers.get('x-forwarded-for') : '';
  if (xff) {
    return xff.split(',')[0].trim();
  }
  const realIp = request?.headers?.get ? request.headers.get('x-real-ip') : '';
  return (realIp || 'local').trim();
}

function getRateLimitKey(request, identifier = '') {
  const ip = getClientIp(request);
  return `${ip}::${String(identifier || '').trim().toLowerCase()}`;
}

function checkRateLimit(request, identifier = '') {
  const key = getRateLimitKey(request, identifier);
  const now = Date.now();
  const recent = (loginAttempts.get(key) || []).filter(ts => now - ts < LOGIN_WINDOW_MS);

  if (recent.length > 0) {
    loginAttempts.set(key, recent);
  } else {
    loginAttempts.delete(key);
  }

  if (recent.length >= LOGIN_MAX_ATTEMPTS) {
    const oldest = recent[0];
    const retryAfterSec = Math.max(1, Math.ceil((LOGIN_WINDOW_MS - (now - oldest)) / 1000));
    return { allowed: false, retryAfterSec, remaining: 0 };
  }

  return { allowed: true, retryAfterSec: 0, remaining: LOGIN_MAX_ATTEMPTS - recent.length };
}

function recordLoginFailure(request, identifier = '') {
  const key = getRateLimitKey(request, identifier);
  const now = Date.now();
  const recent = (loginAttempts.get(key) || []).filter(ts => now - ts < LOGIN_WINDOW_MS);
  recent.push(now);
  loginAttempts.set(key, recent);
}

function clearLoginFailures(request, identifier = '') {
  const key = getRateLimitKey(request, identifier);
  loginAttempts.delete(key);
}

function resetAllRateLimits() {
  loginAttempts.clear();
}

/**
 * CSRF protection for mutating API routes:
 * Blocks browser cross-site requests (Sec-Fetch-Site: cross-site or mismatched Origin/Referer host).
 */
function verifyCsrfOrigin(request) {
  const method = String(request?.method || 'GET').toUpperCase();
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') {
    return { ok: true };
  }

  const headers = request?.headers;
  if (!headers || typeof headers.get !== 'function') {
    return { ok: true };
  }

  const fetchSite = (headers.get('sec-fetch-site') || '').toLowerCase();
  if (fetchSite === 'cross-site') {
    return { ok: false, error: 'Cross-site request blocked by CSRF policy.' };
  }

  const host = (headers.get('x-forwarded-host') || headers.get('host') || '').toLowerCase();
  const origin = headers.get('origin');
  if (origin && host) {
    try {
      const originHost = new URL(origin).host.toLowerCase();
      if (originHost !== host) {
        return { ok: false, error: 'Origin mismatch blocked by CSRF policy.' };
      }
    } catch {
      return { ok: false, error: 'Invalid Origin header.' };
    }
  } else if (!origin) {
    const referer = headers.get('referer');
    if (referer && host) {
      try {
        const refHost = new URL(referer).host.toLowerCase();
        if (refHost !== host) {
          return { ok: false, error: 'Referer mismatch blocked by CSRF policy.' };
        }
      } catch {
        return { ok: false, error: 'Invalid Referer header.' };
      }
    }
  }

  return { ok: true };
}

function validateLogoDataUrl(logo) {
  const val = String(logo || '').trim();
  if (!val) return '';

  if (val.startsWith('/logos/') || val.startsWith('https://')) {
    if (val.length > 500) {
      throw new Error('Logo URL is too long.');
    }
    return val;
  }

  const match = val.match(/^data:image\/(png|jpeg|jpg|webp|gif);base64,([A-Za-z0-9+/=]+)$/i);
  if (!match) {
    throw new Error('Logo must be a PNG, JPEG, WebP, or GIF image (or /logos/... path).');
  }
  if (val.length > 48000) {
    throw new Error('Logo image is too large (max ~35 KB after compression).');
  }
  return val;
}

module.exports = {
  constantTimeEqual,
  hashPassword,
  verifyPassword,
  checkRateLimit,
  recordLoginFailure,
  clearLoginFailures,
  resetAllRateLimits,
  verifyCsrfOrigin,
  validateLogoDataUrl
};

