const crypto = require('node:crypto');

/**
 * Generates a cryptographically random UUID v4.
 */
function generateId() {
  return crypto.randomUUID();
}

/**
 * Normalizes a participant name for case-insensitive uniqueness checks.
 * @param {string} name
 * @returns {string}
 */
function normalizeName(name) {
  return String(name || '')
    .trim()
    .replace(/\s+/g, ' ')
    .toLowerCase();
}

/**
 * Hashes a PIN code using scrypt with a per-user random 16-byte salt.
 * @param {string} pin
 * @returns {string}
 */
function hashPin(pin) {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(String(pin), salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

/**
 * Verifies a plaintext PIN against a stored salt:hash string in constant time.
 * @param {string} pin
 * @param {string} storedHash
 * @returns {boolean}
 */
function verifyPin(pin, storedHash) {
  if (!storedHash || typeof storedHash !== 'string') return false;
  const parts = storedHash.split(':');
  if (parts.length !== 2) return false;
  const [salt, expectedHex] = parts;
  if (!salt || !expectedHex) return false;

  const derived = crypto.scryptSync(String(pin), salt, 64);
  const expected = Buffer.from(expectedHex, 'hex');
  if (derived.length !== expected.length) return false;
  return crypto.timingSafeEqual(derived, expected);
}

/**
 * Signs a JSON payload with HMAC-SHA256 and optional TTL.
 * @param {Record<string, unknown>} payload
 * @param {string} secret
 * @param {number} ttlMs
 * @returns {string}
 */
function signToken(payload, secret, ttlMs = 1000 * 60 * 60 * 24 * 30) {
  const fullPayload = {
    ...payload,
    exp: Date.now() + ttlMs
  };
  const encoded = Buffer.from(JSON.stringify(fullPayload), 'utf8').toString('base64url');
  const sig = crypto
    .createHmac('sha256', secret)
    .update(encoded)
    .digest('base64url');
  return `${encoded}.${sig}`;
}

/**
 * Verifies an HMAC-SHA256 signed token and checks expiration.
 * @param {string} token
 * @param {string} secret
 * @returns {Record<string, unknown> | null}
 */
function verifyToken(token, secret) {
  if (!token || typeof token !== 'string' || !secret) return null;
  const dotIdx = token.indexOf('.');
  if (dotIdx <= 0) return null;

  const encoded = token.slice(0, dotIdx);
  const sig = token.slice(dotIdx + 1);
  if (!encoded || !sig) return null;

  const expectedSig = crypto
    .createHmac('sha256', secret)
    .update(encoded)
    .digest('base64url');

  const sigBuf = Buffer.from(sig, 'utf8');
  const expectedBuf = Buffer.from(expectedSig, 'utf8');
  if (sigBuf.length !== expectedBuf.length) return null;
  if (!crypto.timingSafeEqual(sigBuf, expectedBuf)) return null;

  try {
    const parsed = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8'));
    if (!parsed || typeof parsed !== 'object') return null;
    if (typeof parsed.exp !== 'number' || Date.now() > parsed.exp) return null;
    return parsed;
  } catch {
    return null;
  }
}

module.exports = {
  generateId,
  normalizeName,
  hashPin,
  verifyPin,
  signToken,
  verifyToken
};
