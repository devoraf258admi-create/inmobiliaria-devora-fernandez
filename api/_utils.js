const crypto = require('crypto');

const ALLOWED_USERS = ['admin', 'devora', 'devoraf258admi'];
const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

function base32ToBuffer(base32Str) {
  const clean = String(base32Str || '')
    .toUpperCase()
    .replace(/[\s\-=]+/g, '');

  let bits = '';
  for (let i = 0; i < clean.length; i++) {
    const val = BASE32_ALPHABET.indexOf(clean[i]);
    if (val === -1) {
      throw new Error('Invalid Base32 character in TOTP secret');
    }
    bits += val.toString(2).padStart(5, '0');
  }

  const bytes = [];
  for (let i = 0; i + 8 <= bits.length; i += 8) {
    bytes.push(parseInt(bits.slice(i, i + 8), 2));
  }
  return Buffer.from(bytes);
}

function generateHOTP(secretBuffer, counter) {
  const counterBuf = Buffer.alloc(8);
  let tmp = BigInt(counter);
  for (let i = 7; i >= 0; i--) {
    counterBuf[i] = Number(tmp & 0xffn);
    tmp >>= 8n;
  }

  const hmac = crypto.createHmac('sha1', secretBuffer).update(counterBuf).digest();
  const offset = hmac[hmac.length - 1] & 0x0f;
  const binary =
    ((hmac[offset] & 0x7f) << 24) |
    ((hmac[offset + 1] & 0xff) << 16) |
    ((hmac[offset + 2] & 0xff) << 8) |
    (hmac[offset + 3] & 0xff);

  const otp = binary % 1000000;
  return String(otp).padStart(6, '0');
}

function verifyTOTP(secretBase32, code, windowSteps = 1) {
  const cleanCode = String(code || '').replace(/\s+/g, '').trim();
  if (!/^\d{6}$/.test(cleanCode)) {
    return false;
  }

  const secretBuffer = base32ToBuffer(secretBase32);
  if (secretBuffer.length === 0) {
    return false;
  }

  const currentStep = Math.floor(Date.now() / 1000 / 30);
  const codeBuf = Buffer.from(cleanCode, 'utf8');

  for (let offset = -windowSteps; offset <= windowSteps; offset++) {
    const expected = generateHOTP(secretBuffer, currentStep + offset);
    const expectedBuf = Buffer.from(expected, 'utf8');
    if (crypto.timingSafeEqual(codeBuf, expectedBuf)) {
      return true;
    }
  }
  return false;
}

function getSigningKey() {
  const key =
    process.env.ADMIN_SESSION_SECRET ||
    process.env.ADMIN_TOTP_SECRET ||
    process.env.GITHUB_TOKEN ||
    'devora-fernandez-local-session-secret-2026';
  return crypto.createHash('sha256').update(String(key)).digest();
}

function signSessionToken(username, ttlMs = 12 * 60 * 60 * 1000) {
  const payload = {
    user: String(username || '').toLowerCase(),
    iat: Date.now(),
    exp: Date.now() + ttlMs
  };
  const payloadB64 = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = crypto
    .createHmac('sha256', getSigningKey())
    .update(payloadB64)
    .digest('base64url');
  return `${payloadB64}.${sig}`;
}

function verifySessionToken(token) {
  if (!token || typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 2) return null;

  const [payloadB64, sigB64] = parts;
  if (!payloadB64 || !sigB64) return null;

  const expectedSig = crypto
    .createHmac('sha256', getSigningKey())
    .update(payloadB64)
    .digest('base64url');

  const sigBuf = Buffer.from(sigB64, 'utf8');
  const expectedBuf = Buffer.from(expectedSig, 'utf8');
  if (sigBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(sigBuf, expectedBuf)) {
    return null;
  }

  try {
    const payload = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8'));
    if (!payload || !payload.exp || payload.exp < Date.now()) {
      return null;
    }
    return payload;
  } catch (err) {
    return null;
  }
}

function extractBearerToken(req) {
  const authHeader = req.headers && (req.headers.authorization || req.headers.Authorization);
  if (!authHeader || typeof authHeader !== 'string') return '';
  if (!authHeader.toLowerCase().startsWith('bearer ')) return '';
  return authHeader.slice(7).trim();
}

function verifyCredentials(username, password) {
  const user = String(username || '').trim().toLowerCase();
  const pass = String(password || '').trim();

  const allowedUsers = process.env.ADMIN_USERS
    ? process.env.ADMIN_USERS.split(',').map(u => u.trim().toLowerCase()).filter(Boolean)
    : ALLOWED_USERS;

  if (!allowedUsers.includes(user)) {
    return false;
  }

  const expectedPass = process.env.ADMIN_PASSWORD || 'devora2026';
  const passBuf = Buffer.from(pass, 'utf8');
  const expectedBuf = Buffer.from(expectedPass, 'utf8');
  if (passBuf.length !== expectedBuf.length) {
    return false;
  }
  return crypto.timingSafeEqual(passBuf, expectedBuf);
}

module.exports = {
  base32ToBuffer,
  generateHOTP,
  verifyTOTP,
  signSessionToken,
  verifySessionToken,
  extractBearerToken,
  verifyCredentials
};
