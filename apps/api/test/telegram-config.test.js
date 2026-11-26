import test from 'node:test';
import assert from 'node:assert/strict';
import { loadConfig } from '../src/config.js';

const base = { NODE_ENV: 'development' };
const fakeBotToken = '123456789:' + 'x'.repeat(35);

test('Telegram configuration accepts independently configured Bot API and MTProto credentials', () => {
  const config = loadConfig({
    ...base,
    TELEGRAM_API_ID: '123456',
    TELEGRAM_API_HASH: 'a'.repeat(32),
    TELEGRAM_BOT_TOKEN: fakeBotToken,
    TELEGRAM_BOT_WEBHOOK_SECRET: 'w'.repeat(32),
    TELEGRAM_BOT_WEBHOOK_URL: 'https://api.example.test/api/v1/webhooks/telegram/bot',
  }, { requireKey: false });
  assert.equal(config.telegramApiId, 123456);
  assert.equal(config.telegramApiHash, 'a'.repeat(32));
  assert.equal(config.telegramBotToken.startsWith('123456789:'), true);
  assert.equal(config.telegramBotWebhookSecret.length, 32);
});

test('Telegram configuration rejects incomplete credentials and unsafe webhook URLs', () => {
  assert.throws(() => loadConfig({
    ...base, TELEGRAM_API_ID: '123456',
  }, { requireKey: false }), /must be configured together/);
  assert.throws(() => loadConfig({
    ...base, TELEGRAM_API_ID: '123456', TELEGRAM_API_HASH: 'not-a-hash',
  }, { requireKey: false }), /invalid/);
  assert.throws(() => loadConfig({
    ...base, TELEGRAM_BOT_TOKEN: '123:abcdefghijklmnopqrstuvwxyzABCDE',
  }, { requireKey: false }), /must be configured together/);
  assert.throws(() => loadConfig({
    ...base,
    TELEGRAM_BOT_TOKEN: '123:abcdefghijklmnopqrstuvwxyzABCDE',
    TELEGRAM_BOT_WEBHOOK_SECRET: 'short',
    TELEGRAM_BOT_WEBHOOK_URL: 'https://api.example.test/api/v1/webhooks/telegram/bot',
  }, { requireKey: false }), /32-256/);
  assert.throws(() => loadConfig({
    ...base,
    TELEGRAM_BOT_TOKEN: '123:abcdefghijklmnopqrstuvwxyzABCDE',
    TELEGRAM_BOT_WEBHOOK_SECRET: 'w'.repeat(32),
    TELEGRAM_BOT_WEBHOOK_URL: 'http://api.example.test/api/v1/webhooks/telegram/bot',
  }, { requireKey: false }), /HTTPS webhook URL/);
});
