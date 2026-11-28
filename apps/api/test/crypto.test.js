import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import {
  SecretVault,
  constantTimeHexEqual,
  derivePairingPepper,
  pairingCodeHash,
  randomPairingCode,
  randomToken,
  sha256,
} from '../src/crypto.js';

test('AES-256-GCM vault round-trips with associated data', () => {
  const key = randomBytes(32);
  const vault = new SecretVault(key);
  const secret = Buffer.from('testnet-secret-do-not-log');
  const encrypted = vault.encrypt(secret, 'credential:test:secret');
  assert.notEqual(encrypted.ciphertext, secret.toString('base64'));
  assert.equal(vault.decrypt(encrypted, 'credential:test:secret').toString('utf8'), secret.toString('utf8'));
  assert.throws(() => vault.decrypt(encrypted, 'credential:other:secret'));
  vault.destroy();
  key.fill(0);
});

test('vault detects ciphertext tampering', () => {
  const vault = new SecretVault(randomBytes(32));
  const encrypted = vault.encrypt('sensitive-value', 'bound-record');
  const altered = { ...encrypted, ciphertext: Buffer.from('tampered').toString('base64') };
  assert.throws(() => vault.decrypt(altered, 'bound-record'));
  vault.destroy();
});

test('pairing codes are fixed-width and peppered; bearer tokens have high entropy', () => {
  const pepper = derivePairingPepper(randomBytes(32));
  const code = randomPairingCode();
  assert.match(code, /^\d{8}$/);
  assert.equal(pairingCodeHash(pepper, '00000000'), pairingCodeHash(pepper, '00000000'));
  assert.notEqual(pairingCodeHash(pepper, '00000000'), pairingCodeHash(pepper, '00000001'));
  const token = randomToken();
  assert.ok(token.length >= 40);
  assert.equal(sha256(token).length, 64);
  assert.equal(constantTimeHexEqual(sha256(token), sha256(token)), true);
  assert.equal(constantTimeHexEqual(sha256(token), sha256('different')), false);
});

test('API key display mask contains no control characters or full key', async () => {
  const { maskApiKey } = await import('../src/crypto.js');
  const key = 'SENSITIVE_TESTNET_KEY_12345';
  const masked = maskApiKey(key);
  assert.equal(masked, '****2345');
  assert.doesNotMatch(masked, /[\x00-\x1f\x7f]/);
  assert.ok(!masked.includes(key));
});
