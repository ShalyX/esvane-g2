import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  hkdfSync,
  randomBytes,
  randomInt,
  timingSafeEqual,
} from 'node:crypto';

export function randomToken(bytes = 32) {
  return randomBytes(bytes).toString('base64url');
}

export function randomPairingCode() {
  return String(randomInt(0, 100_000_000)).padStart(8, '0');
}

export function sha256(value) {
  return createHash('sha256').update(value).digest('hex');
}

export function derivePairingPepper(masterKey) {
  return Buffer.from(
    hkdfSync('sha256', masterKey, Buffer.alloc(0), Buffer.from('spot-guard-pairing-code-v1'), 32),
  );
}

export function pairingCodeHash(pepper, code) {
  return createHmac('sha256', pepper).update(code, 'utf8').digest('hex');
}

export function constantTimeHexEqual(left, right) {
  if (typeof left !== 'string' || typeof right !== 'string' || !/^[a-f0-9]{64}$/i.test(left) || !/^[a-f0-9]{64}$/i.test(right)) {
    return false;
  }
  const a = Buffer.from(left, 'hex');
  const b = Buffer.from(right, 'hex');
  return a.length === b.length && timingSafeEqual(a, b);
}

export class SecretVault {
  constructor(masterKey) {
    if (!Buffer.isBuffer(masterKey) || masterKey.length !== 32) {
      throw new Error('Encryption key must be exactly 32 bytes.');
    }
    this.masterKey = Buffer.from(masterKey);
  }

  encrypt(value, aad) {
    const plaintext = Buffer.isBuffer(value) ? Buffer.from(value) : Buffer.from(String(value), 'utf8');
    const nonce = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.masterKey, nonce);
    cipher.setAAD(Buffer.from(aad, 'utf8'));
    const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
    const tag = cipher.getAuthTag();
    plaintext.fill(0);
    return {
      version: 1,
      nonce: nonce.toString('base64'),
      ciphertext: ciphertext.toString('base64'),
      tag: tag.toString('base64'),
    };
  }

  decrypt(envelope, aad) {
    if (!envelope || envelope.version !== 1) throw new Error('Unsupported encrypted secret version.');
    const decipher = createDecipheriv(
      'aes-256-gcm',
      this.masterKey,
      Buffer.from(envelope.nonce, 'base64'),
    );
    decipher.setAAD(Buffer.from(aad, 'utf8'));
    decipher.setAuthTag(Buffer.from(envelope.tag, 'base64'));
    return Buffer.concat([
      decipher.update(Buffer.from(envelope.ciphertext, 'base64')),
      decipher.final(),
    ]);
  }

  destroy() {
    this.masterKey.fill(0);
  }
}

export function maskApiKey(apiKey) {
  const value = Buffer.isBuffer(apiKey) ? apiKey.toString('utf8') : String(apiKey);
  return '****' + value.slice(-4);
}
