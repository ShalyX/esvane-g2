import test from 'node:test';
import assert from 'node:assert/strict';
import { TelegramService } from '../src/telegram-service.js';

test('Telegram service sweeps expired signal content at startup and every five minutes', async () => {
  const calls = [];
  let timer = null;
  let cleared = null;
  const originalSetInterval = globalThis.setInterval;
  const originalClearInterval = globalThis.clearInterval;
  globalThis.setInterval = (callback, delay) => {
    timer = { callback, delay, unrefCalled: false, unref() { this.unrefCalled = true; } };
    return timer;
  };
  globalThis.clearInterval = (handle) => { cleared = handle; };
  const telegramStore = { expireSignals() { calls.push('expire'); } };
  const config = {
    telegramBotToken: null, telegramBotWebhookSecret: null, telegramBotWebhookUrl: null,
    telegramApiId: null, telegramApiHash: null,
  };
  const service = new TelegramService({ config, telegramStore });
  try {
    const status = await service.start();
    assert.equal(status.bot.status, 'NOT_CONFIGURED');
    assert.equal(status.mtproto.status, 'NOT_CONFIGURED');
    assert.deepEqual(calls, ['expire']);
    assert.equal(timer.delay, 5 * 60 * 1000);
    assert.equal(timer.unrefCalled, true);
    timer.callback();
    assert.deepEqual(calls, ['expire', 'expire']);
    await service.stop();
    assert.equal(cleared, timer);
  } finally {
    await service.stop();
    globalThis.setInterval = originalSetInterval;
    globalThis.clearInterval = originalClearInterval;
  }
});
