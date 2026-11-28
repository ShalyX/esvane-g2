import { timingSafeEqual } from 'node:crypto';

function secretMatches(supplied, expected) {
  if (typeof supplied !== 'string' || typeof expected !== 'string' ||
      supplied.length < 1 || expected.length < 1 || supplied.length > 256 || expected.length > 256) {
    return false;
  }
  const a = Buffer.from(supplied, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  return a.length === b.length && timingSafeEqual(a, b);
}

function epochIso(value, fallback) {
  return Number.isInteger(value) && value > 0 ? new Date(value * 1000).toISOString() : fallback;
}

export class TelegramBotApiAdapter {
  constructor({ config, telegramStore, ingestion, fetchImpl = fetch, clock = () => Date.now() }) {
    this.config = config;
    this.telegramStore = telegramStore;
    this.ingestion = ingestion;
    this.fetchImpl = fetchImpl;
    this.clock = clock;
    this.bot = null;
    this.status = 'NOT_CONFIGURED';
  }

  get configured() {
    return Boolean(this.config.telegramBotToken &&
      this.config.telegramBotWebhookSecret && this.config.telegramBotWebhookUrl);
  }

  async _call(method, payload = {}) {
    const token = this.config.telegramBotToken;
    if (!token) throw new Error('BOT_API_NOT_CONFIGURED');
    let response;
    try {
      response = await this.fetchImpl('https://api.telegram.org/bot' + token + '/' + method, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(8000),
      });
    } catch {
      throw new Error('BOT_API_NETWORK_ERROR');
    }
    let body;
    try { body = await response.json(); } catch { throw new Error('BOT_API_RESPONSE_INVALID'); }
    if (!response.ok || body?.ok !== true) {
      throw new Error('BOT_API_' + method.toUpperCase() + '_FAILED');
    }
    return body.result;
  }

  async start() {
    if (!this.config.telegramBotToken) {
      this.status = 'NOT_CONFIGURED';
      return { status: this.status };
    }
    if (!this.config.telegramBotWebhookSecret || !this.config.telegramBotWebhookUrl) {
      this.status = 'CONFIG_INCOMPLETE';
      return { status: this.status };
    }
    try {
      const me = await this._call('getMe');
      this.bot = {
        id: String(me.id),
        username: typeof me.username === 'string' ? me.username : null,
        canReadAllGroupMessages: me.can_read_all_group_messages === true,
      };
      await this._call('setWebhook', {
        url: this.config.telegramBotWebhookUrl,
        secret_token: this.config.telegramBotWebhookSecret,
        allowed_updates: ['message', 'edited_message', 'channel_post', 'edited_channel_post', 'my_chat_member'],
        drop_pending_updates: false,
        max_connections: 10,
      });
      this.status = 'READY';
      return { status: this.status, username: this.bot.username };
    } catch (error) {
      this.status = 'DEGRADED';
      return { status: this.status, errorCode: error.message === 'BOT_API_NETWORK_ERROR' ? error.message : 'BOT_API_SETUP_FAILED' };
    }
  }

  getPublicStatus() {
    return {
      configured: this.configured,
      status: this.status,
      botUsername: this.bot?.username || null,
      botId: this.bot?.id || null,
      canReadAllGroupMessages: this.bot?.canReadAllGroupMessages === true,
      mode: 'READ_ONLY',
    };
  }

  async handleWebhook(update, suppliedSecret) {
    if (!secretMatches(suppliedSecret, this.config.telegramBotWebhookSecret)) return false;
    if (!update || !Number.isSafeInteger(update.update_id) || update.update_id < 0) return false;

    if (update.my_chat_member) {
      this._handleMembership(update.my_chat_member);
      return true;
    }

    const message = update.message || update.edited_message ||
      update.channel_post || update.edited_channel_post;
    if (!message || !message.chat || message.chat.id == null) return true;

    let sources;
    if (message.chat.type === 'private' && message.from?.id != null) {
      const privateText = typeof message.text === 'string' ? message.text : '';
      const link = privateText.trim().match(/^\/link(?:@\w+)?\s+([A-F0-9]{12})$/i);
      if (link) {
        this.telegramStore.consumeBotLinkChallenge({
          code: link[1].toUpperCase(),
          telegramUserId: message.from.id,
          username: message.from.username || null,
          firstName: message.from.first_name || null,
        });
        return true;
      }
      const inbox = this.telegramStore.ensureBotPrivateInbox({
        telegramUserId: message.from.id,
        username: message.from.username || null,
        firstName: message.from.first_name || null,
      });
      sources = inbox && inbox.enabled && inbox.status === 'ACTIVE' ? [inbox] : [];
    } else {
      sources = this.telegramStore.getEnabledSourcesByChatId('BOT_API', String(message.chat.id));
    }
    if (!sources.length) return true;

    // Message bodies are read only after a linked private identity or selected source is confirmed.
    const text = typeof message.text === 'string' ? message.text :
      typeof message.caption === 'string' ? message.caption : '';
    if (!text.trim()) return true;

    const chatUsername = message.chat.username ||
      sources.find((source) => source.username)?.username || null;
    const nativeSourceLink = chatUsername && Number.isSafeInteger(message.message_id)
      ? 'https://t.me/' + chatUsername + '/' + message.message_id
      : null;
    const now = new Date(this.clock()).toISOString();
    const isEdited = Boolean(update.edited_message || update.edited_channel_post);
    const messageTimestamp = epochIso(message.date, now);
    const editTimestamp = isEdited ? epochIso(message.edit_date, now) : null;
    const isSponsored = message.sponsored === true || message.is_sponsored === true ||
      message.is_paid_post === true || message.isPaidPost === true || Boolean(message.sponsor_info);

    for (const source of sources) {
      this.ingestion.ingest({
        source,
        updateKey: 'bot:' + update.update_id,
        providerMessageId: message.message_id,
        providerUpdateId: update.update_id,
        messageTimestamp,
        editTimestamp,
        nativeSourceLink,
        text,
        isSponsored,
      });
    }
    return true;
  }

  _handleMembership(membership) {
    const chat = membership.chat;
    const actor = membership.from;
    const status = membership.new_chat_member?.status;
    if (!chat || !actor?.id || chat.type === 'private' || chat.id == null) return;
    this.telegramStore.updateBotMembershipByChatId(
      chat.id, status, this.bot?.canReadAllGroupMessages === true,
    );
    this.telegramStore.upsertBotDiscoveredSource({
      telegramUserId: actor.id,
      chatId: chat.id,
      chatType: chat.type,
      title: chat.title || chat.username || 'Telegram chat',
      username: chat.username || null,
      botMembershipStatus: status,
      canReadAllGroupMessages: this.bot?.canReadAllGroupMessages === true,
    });
  }
}
