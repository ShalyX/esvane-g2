import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { derivePairingPepper, SecretVault } from '../src/crypto.js';
import { openDatabase } from '../src/db.js';
import { applyTelegramIntegrationsMigration } from '../src/migrations/004_telegram_integrations.js';
import { SpotGuardStore } from '../src/store.js';
import { TradeExecutionStore } from '../src/trade-store.js';
import { TelegramStore } from '../src/telegram-store.js';
import { TelegramIngestionService } from '../src/telegram-ingestion.js';
import { TelegramBotApiAdapter } from '../src/telegram-bot-api.js';
import { TelegramMtprotoManager } from '../src/telegram-mtproto.js';
import { parseTelegramContent, parseTelegramSignal } from '../src/telegram-parser.js';

function setup() {
  const key = randomBytes(32);
  const vault = new SecretVault(key);
  const db = openDatabase(':memory:');
  let now = Date.parse('2026-11-26T10:00:00.000Z');
  const clock = () => now;
  const store = new SpotGuardStore({ db, vault, pairingPepper: derivePairingPepper(key), clock });
  const owner = store.resolveOrCreateUserIdentity({ provider: 'auth0', providerSubject: 'auth0|telegram-owner' });
  const other = store.resolveOrCreateUserIdentity({ provider: 'auth0', providerSubject: 'auth0|telegram-other' });
  const telegramStore = new TelegramStore({ db, vault, clock });
  const ingestion = new TelegramIngestionService({ telegramStore, clock });
  return {
    key, vault, db, store, owner, other, telegramStore, ingestion,
    advance: (ms) => { now += ms; },
    now: () => now,
    close: () => { db.close(); vault.destroy(); key.fill(0); },
  };
}

test('deterministic parser extracts only explicit fields and leaves unsupported directions for review', () => {
  const parsed = parseTelegramSignal('BUY BTCUSDT @ 65000 ENTRY: 65000 SL: 64000 TP1: 68000 15m');
  assert.equal(parsed.status, 'READY_FOR_ORDER_DRAFT');
  assert.equal(parsed.symbol, 'BTCUSDT');
  assert.equal(parsed.side, 'BUY');
  assert.equal(parsed.entryPrice, '65000');
  assert.equal(parsed.stopPrice, '64000');
  assert.deepEqual(parsed.targets, ['68000']);
  assert.equal(parsed.timeframe, '15m');
  assert.ok(parsed.ruleIds.includes('PAIR_COMPACT'));
  assert.ok(parsed.ruleIds.includes('ENTRY_LABEL'));

  const long = parseTelegramSignal('LONG BTCUSDT ENTRY: 65000');
  assert.equal(long.status, 'NEEDS_REVIEW');
  assert.equal(long.side, null);
  assert.match(long.reviewReason, /UNSUPPORTED_DIRECTION/);

  const conflicting = parseTelegramSignal('BUY BTCUSDT SELL ETHUSDT ENTRY: 1');
  assert.equal(conflicting.status, 'NEEDS_REVIEW');
  assert.equal(conflicting.symbol, null);
  assert.match(conflicting.reviewReason, /MULTIPLE_PAIRS/);
  assert.match(conflicting.reviewReason, /CONFLICTING_DIRECTION/);

  const range = parseTelegramSignal('BUY BTCUSDT ENTRY ZONE 64000-65000');
  assert.equal(range.status, 'NEEDS_REVIEW');
  assert.equal(range.entryPrice, null);
  assert.match(range.reviewReason, /ENTRY_RANGE_NEEDS_REVIEW/);
  assert.ok(range.ruleIds.includes('ENTRY_RANGE'));

  const inlineRange = parseTelegramSignal('BUY BTCUSDT @ 64000-65000');
  assert.equal(inlineRange.status, 'NEEDS_REVIEW');
  assert.equal(inlineRange.entryPrice, null);
  assert.match(inlineRange.reviewReason, /ENTRY_RANGE_NEEDS_REVIEW/);
  const sponsored = parseTelegramContent({ text: 'BUY BTCUSDT ENTRY: 65000', sponsored: true });
  assert.equal(sponsored.isSponsored, true);
  assert.equal(sponsored.status, 'NEEDS_REVIEW');
  assert.equal(sponsored.symbol, null);
  assert.deepEqual(sponsored.ruleIds, ['SPONSORED_CONTENT_NOT_PARSED']);
});

test('Telegram migration creates owner-scoped connector, source and signal tables idempotently', () => {
  const ctx = setup();
  try {
    assert.equal(ctx.db.prepare('SELECT COUNT(*) AS count FROM schema_migrations WHERE version = 4').get().count, 1);
    for (const table of [
      'telegram_connectors', 'telegram_bot_identities', 'telegram_bot_link_challenges',
      'telegram_sources', 'telegram_update_receipts', 'telegram_signal_cards',
    ]) {
      assert.ok(ctx.db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?").get(table), table);
    }
    applyTelegramIntegrationsMigration(ctx.db);
    assert.equal(ctx.db.prepare('SELECT COUNT(*) AS count FROM schema_migrations WHERE version = 4').get().count, 1);
  } finally {
    ctx.close();
  }
});

test('Bot API identity linking is one-time and source discovery is scoped to the linked Telegram user', () => {
  const ctx = setup();
  try {
    const challenge = ctx.telegramStore.createBotLinkChallenge(ctx.owner.userId);
    assert.equal(ctx.telegramStore.consumeBotLinkChallenge({
      code: challenge.code, telegramUserId: 42001, username: 'trader', firstName: 'Trader',
    }).ok, true);
    assert.equal(ctx.telegramStore.consumeBotLinkChallenge({
      code: challenge.code, telegramUserId: 42001,
    }).ok, false);
    assert.equal(ctx.telegramStore.getBotIdentity(ctx.owner.userId).telegramUserId, '42001');

    const source = ctx.telegramStore.upsertBotDiscoveredSource({
      telegramUserId: 42001, chatId: -1001001, chatType: 'supergroup',
      title: 'Private Signals', username: null, botMembershipStatus: 'member',
      canReadAllGroupMessages: false,
    });
    assert.equal(source.status, 'DISCOVERED');
    assert.equal(source.enabled, false);
    assert.equal(source.visibilityStatus, 'PARTIAL');
    assert.equal(ctx.telegramStore.listSources(ctx.other.userId).length, 0);

    const enabled = ctx.telegramStore.setSourceEnabled(ctx.owner.userId, source.sourceId, true);
    assert.equal(enabled.status, 'ACTIVE');
    assert.equal(enabled.enabled, true);
    assert.equal(ctx.telegramStore.getEnabledSourcesByChatId('BOT_API', '-1001001').length, 1);
    assert.equal(ctx.telegramStore.getEnabledSourcesByChatId('BOT_API', '-1001001', ctx.other.userId).length, 0);
    assert.equal(ctx.telegramStore.updateBotMembershipByChatId('-1001001', 'kicked'), 1);
    const disconnected = ctx.telegramStore.getSource(ctx.owner.userId, source.sourceId);
    assert.equal(disconnected.status, 'DISCONNECTED');
    assert.equal(disconnected.enabled, false);
    assert.equal(ctx.telegramStore.getEnabledSourcesByChatId('BOT_API', '-1001001').length, 0);
    assert.equal(ctx.telegramStore.updateBotMembershipByChatId('-1001001', 'member', false), 1);
    const rediscovered = ctx.telegramStore.getSource(ctx.owner.userId, source.sourceId);
    assert.equal(rediscovered.status, 'DISCOVERED');
    assert.equal(rediscovered.enabled, false);
  } finally {
    ctx.close();
  }
});

test('selected-source ingestion deduplicates updates, updates edits and clears content on dismissal', () => {
  const ctx = setup();
  try {
    const challenge = ctx.telegramStore.createBotLinkChallenge(ctx.owner.userId);
    ctx.telegramStore.consumeBotLinkChallenge({ code: challenge.code, telegramUserId: 42002 });
    const source = ctx.telegramStore.upsertBotDiscoveredSource({
      telegramUserId: 42002, chatId: -1002002, chatType: 'channel',
      title: 'BTC Desk', username: 'btc_desk', botMembershipStatus: 'member',
    });
    const active = ctx.telegramStore.setSourceEnabled(ctx.owner.userId, source.sourceId, true);
    const event = {
      source: active, updateKey: 'bot:100', providerMessageId: '50', providerUpdateId: '100',
      messageTimestamp: new Date(ctx.now()).toISOString(), editTimestamp: null,
      nativeSourceLink: 'https://t.me/btc_desk/50',
      text: 'BUY BTCUSDT @ 65000 ENTRY: 65000 SL: 64000 TP1: 68000',
    };
    const first = ctx.ingestion.ingest(event);
    assert.equal(first.ok, true);
    assert.equal(first.signal.status, 'READY_FOR_ORDER_DRAFT');
    assert.equal(first.signal.entryPrice, '65000');
    assert.equal(first.signal.nativeSourceLink, 'https://t.me/btc_desk/50');

    const duplicate = ctx.ingestion.ingest(event);
    assert.equal(duplicate.duplicate, true);
    assert.equal(ctx.telegramStore.listSignals(ctx.owner.userId).length, 1);

    const edited = ctx.ingestion.ingest({
      ...event, updateKey: 'bot:101', providerUpdateId: '101', editTimestamp: new Date(ctx.now() + 1000).toISOString(),
      text: 'BUY BTCUSDT @ 65100 ENTRY: 65100 SL: 64000 TP1: 68000',
    });
    assert.equal(edited.signal.signalId, first.signal.signalId);
    assert.equal(edited.signal.entryPrice, '65100');

    assert.equal(ctx.telegramStore.getSignalForDraft(ctx.owner.userId, first.signal.signalId).entryPrice, '65100');
    assert.equal(ctx.telegramStore.getSignalForDraft(ctx.other.userId, first.signal.signalId), null);
    assert.equal(ctx.telegramStore.dismissSignal(ctx.owner.userId, first.signal.signalId), true);
    const dismissed = ctx.telegramStore.getSignalById(ctx.owner.userId, first.signal.signalId);
    assert.equal(dismissed.status, 'DISMISSED');
    assert.equal(dismissed.excerpt, '');
    assert.equal(dismissed.entryPrice, null);
    assert.equal(ctx.telegramStore.getSignalForDraft(ctx.owner.userId, first.signal.signalId), null);
  } finally {
    ctx.close();
  }
});

test('unacted signal content expires after 24 hours and is cleared', () => {
  const ctx = setup();
  try {
    const challenge = ctx.telegramStore.createBotLinkChallenge(ctx.owner.userId);
    ctx.telegramStore.consumeBotLinkChallenge({ code: challenge.code, telegramUserId: 42003 });
    const source = ctx.telegramStore.upsertBotDiscoveredSource({
      telegramUserId: 42003, chatId: -1003003, chatType: 'channel',
      title: 'Expiry Source', botMembershipStatus: 'member',
    });
    const active = ctx.telegramStore.setSourceEnabled(ctx.owner.userId, source.sourceId, true);
    const created = ctx.ingestion.ingest({
      source: active, updateKey: 'bot:200', providerMessageId: '90',
      messageTimestamp: new Date(ctx.now()).toISOString(),
      text: 'BUY ETHUSDT ENTRY: 3200',
    });
    assert.equal(created.signal.status, 'READY_FOR_ORDER_DRAFT');
    ctx.advance(24 * 60 * 60 * 1000 + 1);
    assert.equal(ctx.telegramStore.listSignals(ctx.owner.userId).length, 0);
    const expired = ctx.telegramStore.getSignalById(ctx.owner.userId, created.signal.signalId);
    assert.equal(expired.status, 'EXPIRED');
    assert.equal(expired.excerpt, '');
    assert.equal(expired.symbol, null);
  } finally {
    ctx.close();
  }
});

test('MTProto session is encrypted at rest and connector revocation clears session and source content', () => {
  const ctx = setup();
  try {
    const sessionString = 'telegram-session-secret-value-123456789';
    ctx.telegramStore.saveMtprotoSession(ctx.owner.userId, sessionString, '123456', 'test_user');
    assert.equal(ctx.telegramStore.getMtprotoSession(ctx.owner.userId), sessionString);
    const row = ctx.db.prepare("SELECT session_ciphertext FROM telegram_connectors WHERE owner_user_id = ? AND connector_type = 'MTPROTO'")
      .get(ctx.owner.userId);
    assert.ok(row.session_ciphertext);
    assert.equal(row.session_ciphertext.includes(sessionString), false);

    const source = ctx.telegramStore.upsertMtprotoSource(ctx.owner.userId, {
      chatId: '42', chatType: 'channel', title: 'MTProto Source', username: 'mt_source', enabled: true,
    });
    const created = ctx.ingestion.ingest({
      source, updateKey: 'mtproto:42:7:100', providerMessageId: '7',
      messageTimestamp: new Date(ctx.now()).toISOString(), text: 'SELL ETHUSDT ENTRY: 3200',
    });
    assert.equal(created.signal.status, 'READY_FOR_ORDER_DRAFT');
    assert.equal(ctx.telegramStore.revokeMtprotoConnector(ctx.owner.userId), true);
    assert.equal(ctx.telegramStore.getMtprotoSession(ctx.owner.userId), null);
    const expired = ctx.telegramStore.getSignalById(ctx.owner.userId, created.signal.signalId);
    assert.equal(expired.status, 'EXPIRED');
    assert.equal(expired.excerpt, '');
  } finally {
    ctx.close();
  }
});

test('linked bot private chat acts as a private signal inbox while unlinked private messages are ignored', async () => {
  const ctx = setup();
  try {
    const config = {
      telegramBotToken: '123:abcdefghijklmnopqrstuvwxyzABCDE',
      telegramBotWebhookSecret: 'abcdefghijklmnopqrstuvwxyz123456',
      telegramBotWebhookUrl: 'https://api.example.test/api/v1/webhooks/telegram/bot',
    };
    const adapter = new TelegramBotApiAdapter({
      config, telegramStore: ctx.telegramStore, ingestion: ctx.ingestion,
      fetchImpl: async () => ({ ok: true, async json() { return { ok: true, result: true }; } }),
      clock: () => ctx.now(),
    });
    const challenge = ctx.telegramStore.createBotLinkChallenge(ctx.owner.userId);
    assert.equal(ctx.telegramStore.consumeBotLinkChallenge({
      code: challenge.code, telegramUserId: 43001, username: 'private_trader', firstName: 'Private',
    }).ok, true);

    assert.equal(await adapter.handleWebhook({
      update_id: 501,
      message: {
        chat: { id: 43001, type: 'private' },
        from: { id: 43001, username: 'private_trader', first_name: 'Private' },
        message_id: 77, date: Math.floor(ctx.now() / 1000),
        text: 'BUY BTCUSDT ENTRY: 65000 SL: 64000 TP1: 68000',
      },
    }, config.telegramBotWebhookSecret), true);

    const [source] = ctx.telegramStore.listSources(ctx.owner.userId, 'BOT_API');
    assert.equal(source.chatType, 'unknown');
    assert.match(source.displayName, /private inbox/i);
    assert.equal(source.enabled, true);
    assert.equal(source.status, 'ACTIVE');
    assert.equal(source.visibilityStatus, 'FULL');
    const [signal] = ctx.telegramStore.listSignals(ctx.owner.userId);
    assert.equal(signal.status, 'READY_FOR_ORDER_DRAFT');
    assert.equal(signal.symbol, 'BTCUSDT');
    assert.equal(signal.side, 'BUY');
    assert.equal(signal.entryPrice, '65000');

    assert.equal(await adapter.handleWebhook({
      update_id: 502,
      message: {
        chat: { id: 99999, type: 'private' },
        from: { id: 99999, username: 'unlinked' },
        message_id: 78, date: Math.floor(ctx.now() / 1000),
        text: 'BUY ETHUSDT ENTRY: 3200',
      },
    }, config.telegramBotWebhookSecret), true);
    assert.equal(ctx.telegramStore.listSources(ctx.other.userId, 'BOT_API').length, 0);
    assert.equal(ctx.telegramStore.listSignals(ctx.owner.userId).length, 1);
  } finally {
    ctx.close();
  }
});

test('Bot webhook requires its secret and never reads unselected message bodies', async () => {
  const ctx = setup();
  try {
    const config = {
      telegramBotToken: '123:abcdefghijklmnopqrstuvwxyzABCDE',
      telegramBotWebhookSecret: 'abcdefghijklmnopqrstuvwxyz123456',
      telegramBotWebhookUrl: 'https://api.example.test/api/v1/webhooks/telegram/bot',
    };
    const adapter = new TelegramBotApiAdapter({
      config, telegramStore: ctx.telegramStore, ingestion: ctx.ingestion,
      fetchImpl: async (url) => ({
        ok: true,
        async json() {
          return {
            ok: true,
            result: url.endsWith('/getMe')
              ? { id: 999, username: 'esvane_test_bot', can_read_all_group_messages: false }
              : true,
          };
        },
      }),
      clock: () => ctx.now(),
    });
    assert.equal((await adapter.start()).status, 'READY');
    const invalid = await adapter.handleWebhook({ update_id: 1 }, 'wrong-secret');
    assert.equal(invalid, false);

    const challenge = ctx.telegramStore.createBotLinkChallenge(ctx.owner.userId);
    assert.equal(await adapter.handleWebhook({
      update_id: 2,
      message: {
        chat: { id: 42004, type: 'private' },
        from: { id: 42004, username: 'source_owner', first_name: 'Owner' },
        text: '/link ' + challenge.code,
      },
    }, config.telegramBotWebhookSecret), true);

    assert.equal(await adapter.handleWebhook({
      update_id: 3,
      my_chat_member: {
        chat: { id: -1004004, type: 'channel', title: 'Private Desk' },
        from: { id: 42004 },
        new_chat_member: { status: 'member' },
      },
    }, config.telegramBotWebhookSecret), true);
    const discovered = ctx.telegramStore.listSources(ctx.owner.userId, 'BOT_API')[0];
    assert.ok(discovered);
    assert.equal(discovered.enabled, false);

    let bodyRead = false;
    const unselectedMessage = { chat: { id: -1009999, type: 'channel' }, message_id: 1 };
    Object.defineProperty(unselectedMessage, 'text', {
      get() { bodyRead = true; throw new Error('UNSELECTED_BODY_READ'); },
    });
    assert.equal(await adapter.handleWebhook({
      update_id: 4, channel_post: unselectedMessage,
    }, config.telegramBotWebhookSecret), true);
    assert.equal(bodyRead, false);
  } finally {
    ctx.close();
  }
});

test('MTProto QR login persists encrypted session and filters unselected updates before reading text', async () => {
  const ctx = setup();
  class FakeClient {
    constructor(sessionString) {
      this.inputSession = sessionString;
      this.session = { save: () => 'mtproto-session-secret-0123456789' };
      this.handlers = [];
    }
    async connect() {}
    async checkAuthorization() { return false; }
    async signInUserWithQrCode(_credentials, callbacks) {
      await callbacks.qrCode({ token: Buffer.from('login-token'), expires: Math.floor(ctx.now() / 1000) + 60 });
      return { id: 42005, username: 'mt_user' };
    }
    addEventHandler(callback, builder) { this.handlers.push({ callback, builder }); }
    async getDialogs() {
      return [
        { id: 42, title: 'Channel A', entity: { className: 'Channel', id: 42, title: 'Channel A', username: 'channel_a', megagroup: false } },
        { id: 43, title: 'Group B', entity: { className: 'Chat', id: 43, title: 'Group B' } },
        { id: 44, title: 'User C', entity: { className: 'User', id: 44, username: 'user_c' } },
      ];
    }
    async disconnect() {}
    async logOut() { return true; }
  }

  try {
    let client;
    const manager = new TelegramMtprotoManager({
      config: { telegramApiId: 123456, telegramApiHash: 'a'.repeat(32) },
      telegramStore: ctx.telegramStore,
      ingestion: ctx.ingestion,
      clock: () => ctx.now(),
      clientFactory: (sessionString) => { client = new FakeClient(sessionString); return client; },
      qrEncoder: { async toDataURL(value) { return 'data:image/png;base64,' + Buffer.from(value).toString('base64'); } },
    });
    const challenge = await manager.startQrAuth(ctx.owner.userId);
    const state = manager.authChallenges.get(challenge.challengeId);
    await state.loginPromise;
    const auth = manager.getAuthStatus(ctx.owner.userId, challenge.challengeId);
    assert.equal(auth.status, 'CONNECTED');
    assert.equal(auth.qrDataUrl, null);
    assert.equal(ctx.telegramStore.getMtprotoSession(ctx.owner.userId), 'mtproto-session-secret-0123456789');

    const dialogs = await manager.listDialogs(ctx.owner.userId);
    assert.equal(dialogs.length, 2);
    assert.deepEqual(dialogs.map((dialog) => dialog.chatType), ['channel', 'group']);
    assert.equal(dialogs[0].selected, false);
    assert.equal(dialogs[0].chatId, '-10042');
    assert.equal(dialogs[1].chatId, '-43');

    const source = ctx.telegramStore.upsertMtprotoSource(ctx.owner.userId, {
      chatId: dialogs[0].chatId, chatType: 'channel', title: 'Channel A', username: 'channel_a', enabled: true,
    });
    const handler = client.handlers[0].callback;
    let bodyRead = false;
    const unselected = { id: 1 };
    Object.defineProperty(unselected, 'message', {
      get() { bodyRead = true; throw new Error('UNSELECTED_MTPROTO_BODY_READ'); },
    });
    await handler({ chatId: '999', message: unselected });
    assert.equal(bodyRead, false);

    await handler({
      chatId: '-10042',
      message: {
        id: 10, date: Math.floor(ctx.now() / 1000), message: 'BUY BTCUSDT ENTRY: 65000',
      },
    });
    const signals = ctx.telegramStore.listSignals(ctx.owner.userId);
    assert.equal(signals.length, 1);
    assert.equal(signals[0].sourceId, source.sourceId);
    assert.equal(signals[0].status, 'READY_FOR_ORDER_DRAFT');

    const disconnected = await manager.disconnect(ctx.owner.userId);
    assert.equal(disconnected.ok, true);
    assert.equal(disconnected.telegramLogoutConfirmed, true);
    assert.equal(ctx.telegramStore.getMtprotoSession(ctx.owner.userId), null);
  } finally {
    ctx.close();
  }
});

test('MTProto QR login pauses for 2FA and does not expose the password in status', async () => {
  const ctx = setup();
  class PasswordClient {
    constructor() { this.session = { save: () => 'mtproto-session-secret-password-012345' }; }
    async connect() {}
    async signInUserWithQrCode(_credentials, callbacks) {
      await callbacks.qrCode({ token: Buffer.from('login-token'), expires: Math.floor(ctx.now() / 1000) + 60 });
      const password = await callbacks.password('recovery hint');
      assert.equal(password, 'correct-password');
      return { id: 42006, username: 'mt_user_2' };
    }
    addEventHandler() {}
    async disconnect() {}
  }
  try {
    const manager = new TelegramMtprotoManager({
      config: { telegramApiId: 123456, telegramApiHash: 'b'.repeat(32) },
      telegramStore: ctx.telegramStore, ingestion: ctx.ingestion, clock: () => ctx.now(),
      clientFactory: () => new PasswordClient(),
      qrEncoder: { async toDataURL() { return 'data:image/png;base64,qr'; } },
    });
    const challenge = await manager.startQrAuth(ctx.owner.userId);
    const state = manager.authChallenges.get(challenge.challengeId);
    for (let i = 0; i < 10 && state.status !== 'PASSWORD_REQUIRED'; i++) {
      await new Promise((resolve) => setImmediate(resolve));
    }
    assert.equal(state.status, 'PASSWORD_REQUIRED');
    const publicStatus = manager.getAuthStatus(ctx.owner.userId, challenge.challengeId);
    assert.equal(publicStatus.passwordHint, 'recovery hint');
    assert.equal(JSON.stringify(publicStatus).includes('correct-password'), false);
    assert.equal(manager.submitPassword(ctx.owner.userId, challenge.challengeId, 'correct-password'), true);
    await state.loginPromise;
    assert.equal(state.status, 'CONNECTED');
  } finally {
    ctx.close();
  }
});
