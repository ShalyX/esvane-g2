import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { derivePairingPepper, SecretVault } from '../src/crypto.js';
import { openDatabase } from '../src/db.js';
import { SpotGuardStore } from '../src/store.js';
import { TelegramStore } from '../src/telegram-store.js';
import { createApiServer } from '../src/server.js';

test('Telegram companion and webhook routes enforce authentication, origin and ownership boundaries', async () => {
  const key = randomBytes(32);
  const vault = new SecretVault(key);
  const db = openDatabase(':memory:');
  const store = new SpotGuardStore({ db, vault, pairingPepper: derivePairingPepper(key) });
  const owner = store.resolveOrCreateUserIdentity({ provider: 'auth0', providerSubject: 'auth0|telegram-api-owner' });
  const connection = store.createOwnedConnection({
    ownerUserId: owner.userId,
    apiKey: 'BINANCE_TESTNET_API_KEY_TELEGRAM_API',
    apiSecret: 'BINANCE_TESTNET_API_SECRET_TELEGRAM_API',
    account: { uid: 'telegram-api-owner', permissions: ['SPOT'], canTrade: true },
  });
  const companionCreated = store.createCompanionSession(connection.setupToken);
  const companion = store.getCompanionSession(companionCreated.accessToken);
  const pairing = store.createPairingChallenge({ deviceLabel: 'G2' });
  store.approvePairing({ setupToken: connection.setupToken, pairingCode: pairing.pairingCode });
  const paired = store.pollPairing({ challengeId: pairing.challengeId, pollToken: pairing.pollToken });
  const telegramStore = new TelegramStore({ db, vault });
  const fakeTelegram = {
    async handleBotWebhook(_update, secret) { return secret === 'hook-secret'; },
    getStatus(ownerUserId) {
      return {
        botApi: { configured: false, status: 'NOT_CONFIGURED', identityLinked: false },
        mtproto: { configured: false, connected: false },
        sources: telegramStore.listSources(ownerUserId),
        signals: telegramStore.listSignals(ownerUserId),
      };
    },
    createBotLinkChallenge(ownerUserId) {
      return { challengeId: '12345678-1234-4234-8234-123456789012', code: 'A1B2C3D4E5F6',
        botUsername: 'esvane_test_bot', command: '/link A1B2C3D4E5F6', ownerUserId };
    },
    async startMtprotoQr(ownerUserId) {
      return { challengeId: '87654321-4321-4321-8321-210987654321', status: 'CONNECTING', ownerUserId };
    },
    getMtprotoAuthStatus(ownerUserId, challengeId) {
      return ownerUserId === owner.userId && challengeId === '87654321-4321-4321-8321-210987654321'
        ? { challengeId, status: 'QR_REQUIRED', qrDataUrl: 'data:image/png;base64,qr' } : null;
    },
    submitMtprotoPassword() { return true; },
    cancelMtprotoAuth() { return true; },
    async listMtprotoDialogs() { return [{ chatId: '-10042', chatType: 'channel', title: 'Authorized Channel', username: 'authorized' }]; },
    async disconnectMtproto() { return { ok: true, telegramLogoutConfirmed: true }; },
    async stop() {},
  };
  const config = {
    nodeEnv: 'development',
    host: '127.0.0.1',
    port: 0,
    allowedOrigins: new Set(['http://127.0.0.1:5173']),
    publicOrigin: null,
    trustProxy: false,
    requestBodyLimitBytes: 16 * 1024,
    telegramBotToken: null,
    telegramBotWebhookSecret: null,
    telegramBotWebhookUrl: null,
    telegramApiId: null,
    telegramApiHash: null,
  };
  const server = createApiServer({ config, store, binance: {}, telegramStore, telegramService: fakeTelegram });
  try {
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const base = 'http://127.0.0.1:' + server.address().port;
    const authHeaders = {
      Authorization: 'Bearer ' + companionCreated.accessToken,
      Origin: 'http://127.0.0.1:5173',
      'Content-Type': 'application/json',
    };

    const unauthorized = await fetch(base + '/api/v1/companion/telegram');
    assert.equal(unauthorized.status, 401);

    const summaryResponse = await fetch(base + '/api/v1/companion/telegram', {
      headers: { Authorization: authHeaders.Authorization },
    });
    assert.equal(summaryResponse.status, 200);
    assert.equal((await summaryResponse.json()).botApi.status, 'NOT_CONFIGURED');

    const missingAck = await fetch(base + '/api/v1/companion/telegram/mtproto/qr', {
      method: 'POST', headers: authHeaders, body: JSON.stringify({ acknowledgeAccountRisk: false }),
    });
    assert.equal(missingAck.status, 400);
    assert.equal((await missingAck.json()).error, 'TELEGRAM_ACCOUNT_RISK_ACK_REQUIRED');

    const startQr = await fetch(base + '/api/v1/companion/telegram/mtproto/qr', {
      method: 'POST', headers: authHeaders, body: JSON.stringify({ acknowledgeAccountRisk: true }),
    });
    assert.equal(startQr.status, 201);
    const qr = await startQr.json();
    assert.equal(qr.status, 'CONNECTING');

    const authStatus = await fetch(base + '/api/v1/companion/telegram/mtproto/auth/' + qr.challengeId, {
      headers: { Authorization: authHeaders.Authorization },
    });
    assert.equal(authStatus.status, 200);
    assert.equal((await authStatus.json()).status, 'QR_REQUIRED');

    const unselectedSource = await fetch(base + '/api/v1/companion/telegram/mtproto/sources', {
      method: 'POST', headers: authHeaders,
      body: JSON.stringify({ chatId: '-100999', enabled: true, chatType: 'channel', title: 'Injected Source' }),
    });
    assert.equal(unselectedSource.status, 400);
    assert.equal((await unselectedSource.json()).error, 'TELEGRAM_SOURCE_NOT_IN_ACCOUNT_DIALOGS');
    assert.equal(telegramStore.listSources(owner.userId, 'MTPROTO').length, 0);

    const selectedSource = await fetch(base + '/api/v1/companion/telegram/mtproto/sources', {
      method: 'POST', headers: authHeaders,
      body: JSON.stringify({ chatId: '-10042', enabled: true, chatType: 'group', title: 'Injected Source' }),
    });
    assert.equal(selectedSource.status, 200);
    const selectedSourceBody = await selectedSource.json();
    assert.equal(selectedSourceBody.source.providerChatId, '-10042');
    assert.equal(selectedSourceBody.source.chatType, 'channel');
    assert.equal(selectedSourceBody.source.displayName, 'Authorized Channel');
    assert.equal(selectedSourceBody.source.username, 'authorized');
    const invalidOrigin = await fetch(base + '/api/v1/companion/telegram/mtproto/disconnect', {
      method: 'POST',
      headers: { Authorization: authHeaders.Authorization, Origin: 'https://attacker.example', 'Content-Type': 'application/json' },
      body: '{}',
    });
    assert.equal(invalidOrigin.status, 403);

    const webhookDenied = await fetch(base + '/api/v1/webhooks/telegram/bot', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-telegram-bot-api-secret-token': 'wrong' },
      body: JSON.stringify({ update_id: 1 }),
    });
    assert.equal(webhookDenied.status, 403);

    const webhookAccepted = await fetch(base + '/api/v1/webhooks/telegram/bot', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-telegram-bot-api-secret-token': 'hook-secret' },
      body: JSON.stringify({ update_id: 2 }),
    });
    assert.equal(webhookAccepted.status, 200);

    const signals = await fetch(base + '/api/v1/session/signals', {
      headers: { Authorization: 'Bearer ' + paired.sessionToken },
    });
    assert.equal(signals.status, 200);
    assert.deepEqual((await signals.json()).signals, []);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    db.close();
    vault.destroy();
    key.fill(0);
  }
});
