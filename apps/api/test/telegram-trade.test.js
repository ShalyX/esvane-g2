import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { derivePairingPepper, SecretVault } from '../src/crypto.js';
import { openDatabase } from '../src/db.js';
import { SpotGuardStore } from '../src/store.js';
import { TradeExecutionStore } from '../src/trade-store.js';
import { TelegramStore } from '../src/telegram-store.js';
import { TelegramIngestionService } from '../src/telegram-ingestion.js';

test('Telegram signal handoff creates a provenance-linked draft only for its owner and an active signal', () => {
  const key = randomBytes(32);
  const vault = new SecretVault(key);
  const db = openDatabase(':memory:');
  const clock = () => Date.parse('2026-11-26T12:00:00.000Z');
  const store = new SpotGuardStore({ db, vault, pairingPepper: derivePairingPepper(key), clock });
  const trade = new TradeExecutionStore({ db, vault, pairingPepper: derivePairingPepper(key), clock });
  const telegramStore = new TelegramStore({ db, vault, clock });
  const ingestion = new TelegramIngestionService({ telegramStore, clock });
  try {
    const owner = store.resolveOrCreateUserIdentity({ provider: 'auth0', providerSubject: 'auth0|telegram-trade-owner' });
    const connection = store.createOwnedConnection({
      ownerUserId: owner.userId,
      apiKey: 'BINANCE_TESTNET_KEY_TELEGRAM_123',
      apiSecret: 'BINANCE_TESTNET_SECRET_TELEGRAM_123',
      account: { uid: 'telegram-owner', permissions: ['SPOT'], canTrade: true },
    });
    const companionCreated = store.createCompanionSession(connection.setupToken);
    const companion = store.getCompanionSession(companionCreated.accessToken);
    const challenge = telegramStore.createBotLinkChallenge(owner.userId);
    telegramStore.consumeBotLinkChallenge({ code: challenge.code, telegramUserId: 52001 });
    const source = telegramStore.upsertBotDiscoveredSource({
      telegramUserId: 52001, chatId: -10052001, chatType: 'channel',
      title: 'Trade Signals', botMembershipStatus: 'member',
    });
    const active = telegramStore.setSourceEnabled(owner.userId, source.sourceId, true);
    const signal = ingestion.ingest({
      source: active, updateKey: 'bot:52001', providerMessageId: '900',
      messageTimestamp: new Date(clock()).toISOString(),
      text: 'BUY BTCUSDT ENTRY: 65000',
    }).signal;
    assert.equal(signal.status, 'READY_FOR_ORDER_DRAFT');

    const draft = trade.createTradeIntent(companion, {
      symbol: 'BTCUSDT', side: 'BUY', price: '65000', quantity: '0.001',
    }, { origin: 'TELEGRAM', sourceSignalId: signal.signalId });
    assert.equal(draft.origin, 'TELEGRAM');
    assert.equal(draft.sourceSignalId, signal.signalId);
    assert.equal(draft.status, 'DRAFT');
    assert.deepEqual(draft.source, { name: 'Trade Signals', connector: 'BOT_API' });

    const other = store.resolveOrCreateUserIdentity({ provider: 'auth0', providerSubject: 'auth0|telegram-trade-other' });
    const otherConnection = store.createOwnedConnection({
      ownerUserId: other.userId,
      apiKey: 'BINANCE_TESTNET_KEY_TELEGRAM_OTHER',
      apiSecret: 'BINANCE_TESTNET_SECRET_TELEGRAM_OTHER',
      account: { uid: 'telegram-other', permissions: ['SPOT'], canTrade: true },
    });
    const otherCreated = store.createCompanionSession(otherConnection.setupToken);
    const otherSession = store.getCompanionSession(otherCreated.accessToken);
    const denied = trade.createTradeIntent(otherSession, {
      symbol: 'BTCUSDT', side: 'BUY', price: '65000', quantity: '0.001',
    }, { origin: 'TELEGRAM', sourceSignalId: signal.signalId });
    assert.equal(denied.reason, 'TELEGRAM_SIGNAL_NOT_DRAFTABLE');
    telegramStore.setSourceEnabled(owner.userId, source.sourceId, false);
    assert.equal(trade.getTradeIntentById(owner.userId, connection.connectionId, draft.intentId).source, null);
  } finally {
    db.close();
    vault.destroy();
    key.fill(0);
  }
});
