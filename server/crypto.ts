import crypto from 'node:crypto';

const SCRYPT_KEYLEN = 64;
const SCRYPT_COST = 16384;
const SCRYPT_BLOCK_SIZE = 8;
const SCRYPT_PARALLEL = 1;

// Derive a 32-byte AES-256-GCM key from ENCRYPTION_KEY env var.
// If unset in development, generate an ephemeral in-memory key and emit a clear warning.
let cachedMasterKey: Buffer | null = null;
let usingEphemeralKey = false;

export function getMasterKey(): { key: Buffer; ephemeral: boolean } {
  if (cachedMasterKey) {
    return { key: cachedMasterKey, ephemeral: usingEphemeralKey };
  }
  const envSecret = process.env.ENCRYPTION_KEY?.trim();
  if (envSecret && envSecret.length >= 16) {
    cachedMasterKey = crypto.createHash('sha256').update(envSecret).digest();
    usingEphemeralKey = false;
  } else {
    cachedMasterKey = crypto.randomBytes(32);
    usingEphemeralKey = true;
    console.warn(
      '[RookArena] ENCRYPTION_KEY is not set (or shorter than 16 chars). Using an ephemeral in-memory encryption key for this process. Set ENCRYPTION_KEY in Settings > Secrets or your Cloud Run environment so saved provider keys stay decryptable across restarts.',
    );
  }
  return { key: cachedMasterKey, ephemeral: usingEphemeralKey };
}

export function isEncryptionKeyConfigured(): boolean {
  return !getMasterKey().ephemeral;
}

export function encryptSecret(plaintext: string): {
  encryptedKey: string;
  iv: string;
  authTag: string;
} {
  const { key } = getMasterKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return {
    encryptedKey: encrypted.toString('base64'),
    iv: iv.toString('base64'),
    authTag: authTag.toString('base64'),
  };
}

export function decryptSecret(encryptedKey: string, iv: string, authTag: string): string {
  const { key } = getMasterKey();
  const decipher = crypto.createDecipheriv(
    'aes-256-gcm',
    key,
    Buffer.from(iv, 'base64'),
  );
  decipher.setAuthTag(Buffer.from(authTag, 'base64'));
  const decrypted = Buffer.concat([
    decipher.update(Buffer.from(encryptedKey, 'base64')),
    decipher.final(),
  ]);
  return decrypted.toString('utf8');
}

export function maskApiKey(apiKey: string): string {
  const trimmed = apiKey.trim();
  if (trimmed.length <= 6) {
    return '••••';
  }
  const suffix = trimmed.slice(-4);
  return `••••${suffix}`;
}

export function scrubSecrets(message: string, knownSecrets: string[] = []): string {
  let clean = message || '';
  for (const secret of knownSecrets) {
    if (secret && secret.length >= 6) {
      clean = clean.split(secret).join('[REDACTED_KEY]');
    }
  }
  // Redact common API key shapes across all supported providers if echoed by upstream APIs
  clean = clean
    .replace(/AIza[0-9A-Za-z\-_]{20,}/g, '[REDACTED_GEMINI_KEY]')
    .replace(/sk-ant-[A-Za-z0-9\-_]{16,}/g, '[REDACTED_ANTHROPIC_KEY]')
    .replace(/sk-or-[A-Za-z0-9\-_]{16,}/g, '[REDACTED_OPENROUTER_KEY]')
    .replace(/gsk_[A-Za-z0-9\-_]{16,}/g, '[REDACTED_GROQ_KEY]')
    .replace(/xai-[A-Za-z0-9\-_]{16,}/g, '[REDACTED_XAI_KEY]')
    .replace(/csk-[A-Za-z0-9\-_]{16,}/g, '[REDACTED_CEREBRAS_KEY]')
    .replace(/sk-[A-Za-z0-9\-_]{16,}/g, '[REDACTED_API_KEY]')
    .replace(/Bearer\s+[A-Za-z0-9\-_.]+/gi, 'Bearer [REDACTED]');
  return clean.slice(0, 500);
}

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, SCRYPT_KEYLEN, {
    N: SCRYPT_COST,
    r: SCRYPT_BLOCK_SIZE,
    p: SCRYPT_PARALLEL,
  });
  return `scrypt:${SCRYPT_COST}:${SCRYPT_BLOCK_SIZE}:${SCRYPT_PARALLEL}:${salt}:${derived.toString('hex')}`;
}

export function verifyPassword(password: string, storedHash: string): boolean {
  const parts = storedHash.split(':');
  if (parts.length !== 6 || parts[0] !== 'scrypt') {
    return false;
  }
  const n = Number(parts[1]);
  const r = Number(parts[2]);
  const p = Number(parts[3]);
  const salt = parts[4];
  const expectedHex = parts[5];
  if (!Number.isFinite(n) || !Number.isFinite(r) || !Number.isFinite(p) || !salt || !expectedHex) {
    return false;
  }
  const derived = crypto.scryptSync(password, salt, expectedHex.length / 2, { N: n, r, p });
  const expected = Buffer.from(expectedHex, 'hex');
  if (derived.length !== expected.length) {
    return false;
  }
  return crypto.timingSafeEqual(derived, expected);
}

export function generateOpaqueToken(): string {
  return crypto.randomBytes(32).toString('base64url');
}

export function hashToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}

export function generateId(): string {
  return crypto.randomUUID();
}
