import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { derivePairingPepper, SecretVault } from '../src/crypto.js';
import { openDatabase } from '../src/db.js';
import { SpotGuardStore } from '../src/store.js';
import { TelegramStore } from '../src/telegram-store.js';
import { TelegramService } from '../src/telegram-service.js';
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
    listSignals(ownerUserId, limit) { return telegramStore.listSignals(ownerUserId, limit); },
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

test('Bot webhook creates an editable draft and MTProto channel views keep official ads separate', async () => {
  const key = randomBytes(32);
  const vault = new SecretVault(key);
  const db = openDatabase(':memory:');
  const store = new SpotGuardStore({ db, vault, pairingPepper: derivePairingPepper(key) });
  const telegramStore = new TelegramStore({ db, vault });
  const origin = 'http://127.0.0.1:5173';
  let now = Date.now();
  const clock = () => now;
  const config = {
    nodeEnv: 'development', allowedOrigins: new Set([origin]), requestBodyLimitBytes: 16384,
    telegramBotToken: '123:project_bot_token_test_value', telegramBotWebhookSecret: 'test-webhook-secret',
    telegramBotWebhookUrl: 'https://api.example.test/api/v1/webhooks/telegram/bot',
    telegramApiId: 12345, telegramApiHash: 'a'.repeat(32), telegramMtprotoPreviewEnabled: true,
  };
  const makeOwner = (label) => {
    const owner = store.resolveOrCreateUserIdentity({ provider: 'auth0', providerSubject: 'auth0|' + label });
    const connection = store.createOwnedConnection({
      ownerUserId: owner.userId, apiKey: 'TEST_KEY_' + label, apiSecret: 'TEST_SECRET_' + label,
      account: { permissions: ['SPOT'], canTrade: true },
    });
    store.saveSelectedSymbol(connection.connectionId, 'BTCUSDT');
    return { ownerUserId: owner.userId, token: store.createCompanionSession(connection.setupToken).accessToken };
  };
  const owner = makeOwner('telegram-channel-owner');
  const other = makeOwner('telegram-channel-other');
  const randomId = Buffer.from('provider-private-id');
  const rpc = [];
  const handlers = [];
  let adFetchAvailable = true;
  const mtClient = {
    session: { save: () => 'test-only-telegram-session-string' },
    async connect() {},
    async signInUserWithQrCode(_credentials, callbacks) {
      await callbacks.qrCode({ token: Buffer.from('qr'), expires: Math.floor(now / 1000) + 30 });
      return { id: 99 };
    },
    addEventHandler(handler) { handlers.push(handler); },
    async getDialogs() {
      return [{ title: 'Test channel', entity: { className: 'Channel', id: 42, username: 'channel_qa' } }];
    },
    async getEntity(username) {
      assert.equal(username, '@joined_qa');
      return { className: 'Channel', id: 42, title: 'Test channel', username: 'joined_qa' };
    },
    async getInputEntity(id) {
      assert.equal(id, -10042);
      return { className: 'InputPeerChannel', channelId: 42 };
    },
    async invoke(request) {
      if (request.className === 'channels.GetParticipant') {
        assert.equal(request.participant.className, 'InputPeerSelf');
        return { participant: { className: 'ChannelParticipantSelf' } };
      }
      rpc.push(request);
      if (request.className === 'messages.GetSponsoredMessages' && !adFetchAvailable) throw new Error('NETWORK_ERROR');
      if (request.className === 'messages.GetSponsoredMessages') return {
        className: 'messages.SponsoredMessages',
        messages: [{
          randomId, title: 'Test sponsor', message: 'BUY BTCUSDT ENTRY: 90000', buttonText: 'Open Telegram',
          url: 'https://t.me/example', recommended: true, sponsorInfo: 'Sponsor details', canReport: true,
          entities: [{ className: 'MessageEntityBold', offset: 0, length: 3 }],
        }, {
          randomId: Buffer.from('plain-text-test-ad'), title: 'Plain text sponsor',
          message: 'Telegram sent this message without formatting.', buttonText: 'Open Telegram',
          url: 'https://t.me/example', entities: null,
        }],
      };
      assert.deepEqual(request.randomId, randomId);
      if (request.className === 'messages.ReportSponsoredMessage') {
        if (!request.option.length) return {
          className: 'channels.SponsoredMessageReportResultChooseOption', title: 'Choose a reason',
          options: [{ text: 'Spam', option: Buffer.from('spam') }],
        };
        assert.deepEqual(request.option, Buffer.from('spam'));
        return { className: 'channels.SponsoredMessageReportResultReported' };
      }
      return true;
    },
    async disconnect() {},
    async logOut() { return true; },
  };
  const telegram = new TelegramService({
    config, telegramStore, clock, mtprotoClientFactory: () => mtClient,
    qrEncoder: { async toDataURL() { return 'data:image/png;base64,qr'; } },
    fetchImpl: async (url) => Response.json({
      ok: true, result: url.endsWith('/getMe') ? { id: 900, username: 'esvane_qa_bot' } : true,
    }),
  });
  const server = createApiServer({
    config, store, telegramStore, telegramService: telegram, clock,
    binance: { async getSymbolInfo() { return { status: 'TRADING', quoteAsset: 'USDT' }; } },
  });
  try {
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const base = 'http://127.0.0.1:' + server.address().port;
    const prefix = '/api/v1/companion/telegram';
    const request = async (path, { method = 'GET', body, token = owner.token, expected = 200, headers = {} } = {}) => {
      const response = await fetch(base + path, {
        method,
        headers: { ...(token ? { Authorization: 'Bearer ' + token } : {}), ...headers,
          ...(body ? { Origin: origin, 'Content-Type': 'application/json' } : {}) },
        body: body && JSON.stringify(body),
      });
      const result = await response.json();
      assert.equal(response.status, expected, JSON.stringify(result));
      return result;
    };
    const post = (path, body, expected = 200) => request(path, { method: 'POST', body, expected });
    const webhook = (update) => request('/api/v1/webhooks/telegram/bot', {
      method: 'POST', token: null, body: update,
      headers: { 'X-Telegram-Bot-Api-Secret-Token': 'test-webhook-secret' },
    });
    assert.equal((await telegram.start()).bot.status, 'READY');
    const link = await post(prefix + '/bot/link-challenges', {}, 201);
    const actor = { id: 50 };
    await webhook({ update_id: 1, message: { from: actor, chat: { id: 50, type: 'private' }, text: link.command } });
    const botChannel = { id: -1004001, type: 'channel', title: 'Bot source' };
    await webhook({ update_id: 2, my_chat_member: { chat: botChannel, from: actor, new_chat_member: { status: 'administrator' } } });
    const botSource = (await request(prefix)).sources[0];
    await post(prefix + '/sources/' + botSource.sourceId + '/enabled', { enabled: true });
    await webhook({
      update_id: 3, channel_post: { chat: botChannel, message_id: 21, text: 'BUY BTCUSDT ENTRY: 51000' },
    });
    const [botSignal] = (await request(prefix + '/signals')).signals;
    assert.equal(botSignal.entryPrice, '51000');
    await request('/api/v1/companion/trade-settings', {
      method: 'PUT', body: { maxSpreadBps: 10 },
    });
    const { intent } = await post('/api/v1/companion/trade-intents', {
      side: botSignal.side, price: '50950', quantity: '0.00010', sourceSignalId: botSignal.signalId,
    }, 201);
    assert.equal(intent.origin, 'TELEGRAM');
    assert.equal(intent.sourceSignalId, botSignal.signalId);
    const edited = await request('/api/v1/companion/trade-intents/' + intent.intentId, {
      method: 'PATCH', body: { symbol: 'BTCUSDT', side: 'BUY', price: '50900', quantity: '0.00011' },
    });
    assert.equal(edited.intent.price, '50900');
    assert.equal(edited.intent.sourceSignalId, botSignal.signalId);
    assert.equal(db.prepare('SELECT count(*) AS count FROM exchange_orders').get().count, 0);

    const qr = await post(prefix + '/mtproto/qr', { acknowledgeAccountRisk: true }, 201);
    await telegram.mtproto.authChallenges.get(qr.challengeId).loginPromise;
    assert.equal((await request(prefix + '/mtproto/auth/' + qr.challengeId)).status, 'CONNECTED');
    const { source } = await post(prefix + '/mtproto/channels', { username: '@joined_qa' });
    await handlers[0]({ chatId: '-10042', message: { id: 41, date: Math.floor(now / 1000), message: 'BUY BTCUSDT ENTRY: 52000' } });
    const summary = (await request(prefix + '/signals')).signals.find((signal) => signal.connectorType === 'MTPROTO');
    assert.equal(summary.entryPrice, '52000');
    assert.equal(summary.excerpt, '');
    assert.equal(summary.sourceViewRequired, true);
    assert.equal(rpc.length, 0, 'summary does not count or fetch ads');
    const scope = prefix + '/sources/' + source.sourceId;
    await request(scope + '/channel', { token: other.token, expected: 404 });
    const [opened, cached] = await Promise.all([request(scope + '/channel'), request(scope + '/channel')]);
    assert.equal(opened.signals[0].excerpt, 'BUY BTCUSDT ENTRY: 52000');
    assert.equal(opened.signals.length, 1, 'official ad was never parsed as a signal');
    assert.equal(opened.ads.length, 2);
    assert.equal(opened.ads[0].text, 'BUY BTCUSDT ENTRY: 90000');
    assert.equal(opened.ads[0].recommended, true);
    assert.equal(opened.ads[0].entities[0].kind, 'Bold');
    assert.equal(opened.ads[1].text, 'Telegram sent this message without formatting.');
    assert.deepEqual(opened.ads[1].entities, []);
    assert.ok(!JSON.stringify(opened).includes('randomId'));
    assert.equal(opened.ads[0].id, cached.ads[0].id);
    assert.equal(rpc.length, 1, 'concurrent opens share the five-minute cache');
    const action = scope + '/sponsored/' + opened.ads[0].id;
    await Promise.all([post(action + '/view', {}), post(action + '/view', {})]);
    await post(action + '/click', {});
    const choices = await post(action + '/report', {});
    assert.equal((await post(action + '/report', { optionId: choices.options[0].id })).status, 'REPORTED');
    assert.deepEqual(rpc.map((entry) => entry.className), [
      'messages.GetSponsoredMessages', 'messages.ViewSponsoredMessage', 'messages.ClickSponsoredMessage',
      'messages.ReportSponsoredMessage', 'messages.ReportSponsoredMessage',
    ]);
    await request(action + '/click', { token: other.token, method: 'POST', body: {}, expected: 404 });
    now += 300_000;
    await post(action + '/view', {}, 409);
    adFetchAvailable = false;
    const unavailable = await request(scope + '/channel', { expected: 409 });
    assert.equal(unavailable.signals, undefined, 'channel content stays closed if sponsorship is unavailable');
    adFetchAvailable = true;
    const reopened = await request(scope + '/channel');
    assert.notEqual(reopened.ads[0].id, opened.ads[0].id);
    await post(scope + '/enabled', { enabled: false });
    await request(scope + '/channel', { expected: 404 });
    const production = new TelegramService({ config: { ...config, nodeEnv: 'production' }, telegramStore });
    assert.equal(production.mtprotoPolicyBlocked, true);
  } finally {
    await telegram.stop();
    await new Promise((resolve) => server.close(resolve));
    db.close();
    vault.destroy();
    key.fill(0);
  }
});
