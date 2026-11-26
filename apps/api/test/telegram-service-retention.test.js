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
  const telegramStore = {
    expireSignals() { calls.push('expire'); },
    getSummary() { return { mtproto: null, botApi: null, sources: [], signals: [] }; },
  };
  const config = {
    telegramBotToken: null, telegramBotWebhookSecret: null, telegramBotWebhookUrl: null,
    telegramApiId: 123456, telegramApiHash: 'a'.repeat(32),
  };
  const service = new TelegramService({ config, telegramStore });
  try {
    const status = await service.start();
    assert.equal(status.bot.status, 'NOT_CONFIGURED');
    assert.equal(status.mtproto.status, 'POLICY_BLOCKED');
    assert.equal(service.mtproto.configured, true);
    assert.equal(service.getStatus('owner').mtproto.policyBlocked, true);
    await assert.rejects(() => service.startMtprotoQr('owner'), /TELEGRAM_MTPROTO_POLICY_GATE_CLOSED/);
    await assert.rejects(() => service.listMtprotoDialogs('owner'), /TELEGRAM_MTPROTO_POLICY_GATE_CLOSED/);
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
