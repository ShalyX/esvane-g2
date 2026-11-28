import { TelegramIngestionService } from './telegram-ingestion.js';
import { TelegramBotApiAdapter } from './telegram-bot-api.js';
import { TelegramMtprotoManager } from './telegram-mtproto.js';
import { TelegramSponsoredMessages } from './telegram-sponsored.js';

function signalSummary(signal) {
  if (signal.connectorType !== 'MTPROTO' || signal.chatType !== 'channel') return signal;
  return { ...signal, excerpt: '', nativeSourceLink: null, sourceViewRequired: true };
}

export class TelegramService {
  constructor({ config, telegramStore, fetchImpl = fetch, clock = () => Date.now(), mtprotoClientFactory = null, qrEncoder = null }) {
    this.config = config;
    this.telegramStore = telegramStore;
    this.ingestion = new TelegramIngestionService({ telegramStore, clock });
    this.bot = new TelegramBotApiAdapter({ config, telegramStore, ingestion: this.ingestion, fetchImpl, clock });
    this.cleanupTimer = null;
    this.mtprotoPolicyBlocked = config.nodeEnv === 'production' || config.telegramMtprotoPreviewEnabled !== true;
    this.sponsored = new TelegramSponsoredMessages({ clock });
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
    const mtproto = this.mtprotoPolicyBlocked
      ? { status: 'POLICY_BLOCKED', restored: 0 }
      : await this.mtproto.start();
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
    const summary = this.telegramStore.getSummary(ownerUserId, { includeMtproto: !this.mtprotoPolicyBlocked });
    return {
      botApi: {
        ...this.bot.getPublicStatus(),
        identityLinked: Boolean(summary.botApi?.identityLinked),
        identity: summary.botApi?.identity || null,
        connector: summary.botApi || null,
      },
      mtproto: {
        configured: this.mtproto.configured,
        connected: !this.mtprotoPolicyBlocked && summary.mtproto?.status === 'ACTIVE' &&
          this.mtproto.clients.has(ownerUserId),
        policyBlocked: this.mtprotoPolicyBlocked,
        connector: this.mtprotoPolicyBlocked
          ? { ...(summary.mtproto || {}), status: 'POLICY_BLOCKED' }
          : summary.mtproto,
      },
      sources: summary.sources,
      signals: summary.signals.map(signalSummary),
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

  listSignals(ownerUserId, limit) {
    return this.telegramStore.listSignals(ownerUserId, limit, {
      includeMtproto: !this.mtprotoPolicyBlocked,
    }).map(signalSummary);
  }

  getChannelContext(ownerUserId, sourceId) {
    if (this.mtprotoPolicyBlocked) throw new Error('TELEGRAM_MTPROTO_POLICY_GATE_CLOSED');
    const source = this.telegramStore.getSource(ownerUserId, sourceId);
    const client = this.mtproto.clients.get(ownerUserId);
    if (!client || source?.connectorType !== 'MTPROTO' || source.chatType !== 'channel' ||
        !source.enabled || source.status !== 'ACTIVE' ||
        !this.telegramStore.getEnabledSourcesByChatId('MTPROTO', source.providerChatId, ownerUserId).length) {
      throw new Error('TELEGRAM_CHANNEL_NOT_AVAILABLE');
    }
    return { source, client };
  }

  async openChannel(ownerUserId, sourceId) {
    const { source, client } = this.getChannelContext(ownerUserId, sourceId);
    const ads = await this.sponsored.open(ownerUserId, source, client);
    const current = this.getChannelContext(ownerUserId, sourceId);
    if (current.client !== client) throw new Error('TELEGRAM_CHANNEL_NOT_AVAILABLE');
    return { source, signals: this.telegramStore.listSignals(ownerUserId, 50, { sourceId }), ads };
  }

  async sponsoredAction(ownerUserId, sourceId, adId, action, options = {}) {
    const { client } = this.getChannelContext(ownerUserId, sourceId);
    const ad = this.sponsored.ad(ownerUserId, sourceId, client, adId);
    if (!ad) throw new Error('TELEGRAM_AD_EXPIRED');
    if (action === 'view') {
      if (!await this.sponsored.view(ad, client)) throw new Error('TELEGRAM_AD_VIEW_UNCONFIRMED');
      return {};
    }
    if (action === 'click') {
      if (!await this.sponsored.click(ad, client, options)) throw new Error('TELEGRAM_AD_CLICK_UNCONFIRMED');
      return {};
    }
    if (action === 'report') {
      const result = await this.sponsored.report(ad, client, options.optionId);
      if (result.status === 'ADS_HIDDEN') this.sponsored.clear(ownerUserId);
      return result;
    }
    const media = await this.sponsored.media(ad, client, action);
    if (!media) throw new Error('TELEGRAM_AD_MEDIA_UNAVAILABLE');
    if (this.getChannelContext(ownerUserId, sourceId).client !== client) throw new Error('TELEGRAM_CHANNEL_NOT_AVAILABLE');
    return media;
  }

  clearSponsored(ownerUserId, sourceId) {
    this.sponsored.clear(ownerUserId, sourceId);
  }

  async startMtprotoQr(ownerUserId) {
    if (this.mtprotoPolicyBlocked) throw new Error('TELEGRAM_MTPROTO_POLICY_GATE_CLOSED');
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
    if (this.mtprotoPolicyBlocked) throw new Error('TELEGRAM_MTPROTO_POLICY_GATE_CLOSED');
    return this.mtproto.listDialogs(ownerUserId);
  }

  async resolveJoinedMtprotoChannel(ownerUserId, username) {
    if (this.mtprotoPolicyBlocked) throw new Error('TELEGRAM_MTPROTO_POLICY_GATE_CLOSED');
    return this.mtproto.resolveJoinedChannel(ownerUserId, username);
  }

  async disconnectMtproto(ownerUserId) {
    this.clearSponsored(ownerUserId);
    return this.mtproto.disconnect(ownerUserId);
  }
}
