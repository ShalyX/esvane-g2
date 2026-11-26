import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { derivePairingPepper, SecretVault } from '../src/crypto.js';
import { openDatabase } from '../src/db.js';
import { SpotGuardStore } from '../src/store.js';
import { TelegramStore } from '../src/telegram-store.js';
import { TelegramIngestionService } from '../src/telegram-ingestion.js';
import { TelegramMtprotoManager } from '../src/telegram-mtproto.js';

test('MTProto QR login expires and aborts an uncompleted account authorization', async () => {
  const key = randomBytes(32);
  const vault = new SecretVault(key);
  const db = openDatabase(':memory:');
  let now = Date.parse('2026-11-26T12:00:00.000Z');
  const clock = () => now;
  const store = new SpotGuardStore({ db, vault, pairingPepper: derivePairingPepper(key), clock });
  const owner = store.resolveOrCreateUserIdentity({ provider: 'auth0', providerSubject: 'auth0|telegram-ttl' });
  const telegramStore = new TelegramStore({ db, vault, clock });
  const ingestion = new TelegramIngestionService({ telegramStore, clock });
  class PendingClient {
    constructor() { this.session = { save: () => 'pending-session-0123456789' }; }
    async connect() {}
    async signInUserWithQrCode(_credentials, callbacks) {
      await callbacks.qrCode({ token: Buffer.from('pending-login'), expires: Math.floor(now / 1000) + 60 });
      return await new Promise((_resolve, reject) => {
        callbacks.abortSignal.addEventListener('abort', () => {
          const error = new Error('aborted');
          error.name = 'AbortError';
          reject(error);
        }, { once: true });
      });
    }
    addEventHandler() {}
    async disconnect() {}
  }
  try {
    const manager = new TelegramMtprotoManager({
      config: { telegramApiId: 123456, telegramApiHash: 'c'.repeat(32) },
      telegramStore, ingestion, clock,
      clientFactory: () => new PendingClient(),
      qrEncoder: { async toDataURL() { return 'data:image/png;base64,qr'; } },
    });
    const challenge = await manager.startQrAuth(owner.userId);
    const state = manager.authChallenges.get(challenge.challengeId);
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(state.status, 'QR_REQUIRED');
    now += 5 * 60 * 1000 + 1;
    const expired = manager.getAuthStatus(owner.userId, challenge.challengeId);
    assert.equal(expired.status, 'CANCELED');
    assert.equal(state.abortController.signal.aborted, true);
    await state.loginPromise;
    assert.equal(state.status, 'CANCELED');
    assert.equal(telegramStore.getMtprotoSession(owner.userId), null);
  } finally {
    db.close();
    vault.destroy();
    key.fill(0);
  }
});
