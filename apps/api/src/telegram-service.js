import { TelegramIngestionService } from './telegram-ingestion.js';
import { TelegramBotApiAdapter } from './telegram-bot-api.js';
import { TelegramMtprotoManager } from './telegram-mtproto.js';

export class TelegramService {
  constructor({ config, telegramStore, fetchImpl = fetch, clock = () => Date.now(), mtprotoClientFactory = null, qrEncoder = null }) {
    this.config = config;
    this.telegramStore = telegramStore;
    this.ingestion = new TelegramIngestionService({ telegramStore, clock });
    this.bot = new TelegramBotApiAdapter({ config, telegramStore, ingestion: this.ingestion, fetchImpl, clock });
    this.cleanupTimer = null;
    this.mtproto = new TelegramMtprotoManager({
      config, telegramStore, ingestion: this.ingestion, clock,
      clientFactory: mtprotoClientFactory,
      ...(qrEncoder ? { qrEncoder } : {}),
    });
  }

  async start() {
    this.telegramStore.expireSignals();
    if (!this.cleanupTimer) {
      this.cleanupTimer = setInterval(() => {
        try { this.telegramStore.expireSignals(); }
        catch { /* Retention cleanup retries on the next interval. */ }
      }, 5 * 60 * 1000);
      this.cleanupTimer.unref?.();
    }
    const bot = await this.bot.start();
    const mtproto = await this.mtproto.start();
    return { bot, mtproto };
  }

  async stop() {
    if (this.cleanupTimer) clearInterval(this.cleanupTimer);
    this.cleanupTimer = null;
    await this.mtproto.stop();
  }

  async handleBotWebhook(update, suppliedSecret) {
    return this.bot.handleWebhook(update, suppliedSecret);
  }

  getStatus(ownerUserId) {
    const summary = this.telegramStore.getSummary(ownerUserId);
    return {
      botApi: {
        ...this.bot.getPublicStatus(),
        identityLinked: Boolean(summary.botApi?.identityLinked),
        identity: summary.botApi?.identity || null,
        connector: summary.botApi || null,
      },
      mtproto: {
        configured: this.mtproto.configured,
        connected: summary.mtproto?.status === 'ACTIVE',
        connector: summary.mtproto,
      },
      sources: summary.sources,
      signals: summary.signals,
      policy: {
        readOnly: true,
        deterministicParsingOnly: true,
        noAiMlEgress: true,
        unactedSignalRetentionHours: 24,
        sourceSelectionRequired: true,
      },
    };
  }

  createBotLinkChallenge(ownerUserId) {
    const status = this.bot.getPublicStatus();
    if (!status.configured || !status.botUsername || status.status !== 'READY') {
      throw new Error('TELEGRAM_BOT_API_NOT_READY');
    }
    const challenge = this.telegramStore.createBotLinkChallenge(ownerUserId, 600);
    return {
      ...challenge,
      botUsername: status.botUsername,
      command: '/link ' + challenge.code,
      instructions: 'Open the bot in Telegram and send this one-time command in its private chat. The bot will not reply.',
    };
  }

  async startMtprotoQr(ownerUserId) {
    return this.mtproto.startQrAuth(ownerUserId);
  }

  getMtprotoAuthStatus(ownerUserId, challengeId) {
    return this.mtproto.getAuthStatus(ownerUserId, challengeId);
  }

  submitMtprotoPassword(ownerUserId, challengeId, password) {
    return this.mtproto.submitPassword(ownerUserId, challengeId, password);
  }

  cancelMtprotoAuth(ownerUserId, challengeId) {
    return this.mtproto.cancelAuth(ownerUserId, challengeId);
  }

  async listMtprotoDialogs(ownerUserId) {
    return this.mtproto.listDialogs(ownerUserId);
  }

  async disconnectMtproto(ownerUserId) {
    return this.mtproto.disconnect(ownerUserId);
  }
}
