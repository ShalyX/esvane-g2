import { randomUUID } from 'node:crypto';
import { Api, TelegramClient, utils } from 'teleproto';
import { StringSession } from 'teleproto/sessions';
import { NewMessage, EditedMessage } from 'teleproto/events';
import QRCode from 'qrcode';

function safeErrorCode(error) {
  const candidate = String(error?.name || error?.code || 'TELEGRAM_AUTH_FAILED').toUpperCase();
  return /^[A-Z0-9_]{1,48}$/.test(candidate) ? candidate : 'TELEGRAM_AUTH_FAILED';
}

function toId(value) {
  if (value == null) return null;
  try { return value.toString(); } catch { return null; }
}

export class TelegramMtprotoManager {
  constructor({ config, telegramStore, ingestion, clock = () => Date.now(), clientFactory = null, qrEncoder = QRCode }) {
    this.config = config;
    this.telegramStore = telegramStore;
    this.ingestion = ingestion;
    this.clock = clock;
    this.qrEncoder = qrEncoder;
    this.clientFactory = clientFactory || ((sessionString, catchUp) => new TelegramClient(
      new StringSession(sessionString),
      Number(config.telegramApiId),
      config.telegramApiHash,
      {
        connectionRetries: 5,
        reconnectRetries: 10,
        retryDelay: 1500,
        autoReconnect: true,
        catchUp,
        sequentialUpdates: true,
        entityCache: { max: 2048, ttl: 30 * 60 * 1000 },
        deviceModel: 'Esvane Server',
        appVersion: '0.1.0',
        langCode: 'en',
        systemLangCode: 'en',
      },
    ));
    this.clients = new Map();
    this.authChallenges = new Map();
  }

  get configured() {
    return Number.isInteger(Number(this.config.telegramApiId)) &&
      Number(this.config.telegramApiId) > 0 &&
      typeof this.config.telegramApiHash === 'string' &&
      this.config.telegramApiHash.length >= 16;
  }

  async start() {
    if (!this.configured) return { status: 'NOT_CONFIGURED', restored: 0 };
    let restored = 0;
    for (const item of this.telegramStore.listActiveMtprotoSessions()) {
      const client = this.clientFactory(item.sessionString, true);
      this._attachHandlers(item.ownerUserId, client);
      try {
        await client.connect();
        if (await client.checkAuthorization()) {
          this.clients.set(item.ownerUserId, client);
          this.telegramStore.markConnectorStatus(item.ownerUserId, 'MTPROTO', 'ACTIVE');
          restored += 1;
        } else {
          await client.disconnect().catch(() => {});
          this.telegramStore.markConnectorStatus(item.ownerUserId, 'MTPROTO', 'AUTH_REQUIRED', 'SESSION_NOT_AUTHORIZED');
        }
      } catch {
        await client.disconnect().catch(() => {});
        this.telegramStore.markConnectorStatus(item.ownerUserId, 'MTPROTO', 'DEGRADED', 'SESSION_RECONNECT_FAILED');
      }
    }
    return { status: 'READY', restored };
  }

  async startQrAuth(ownerUserId) {
    if (!this.configured) throw new Error('TELEGRAM_MTPROTO_NOT_CONFIGURED');
    if (this.clients.has(ownerUserId)) throw new Error('TELEGRAM_MTPROTO_ALREADY_CONNECTED');
    for (const [id, state] of this.authChallenges) {
      if (state.ownerUserId === ownerUserId && !['FAILED','CONNECTED','CANCELED'].includes(state.status)) {
        throw new Error('TELEGRAM_MTPROTO_AUTH_ALREADY_PENDING');
      }
      if (state.finishedAt && this.clock() - state.finishedAt > 5 * 60 * 1000) this.authChallenges.delete(id);
    }

    const challengeId = randomUUID();
    const client = this.clientFactory('', false);
    const abortController = new AbortController();
    const state = {
      challengeId, ownerUserId, status: 'CONNECTING', qrDataUrl: null, qrUrl: null,
      qrExpiresAt: null, passwordHint: null, errorCode: null, createdAt: this.clock(),
      expiresAt: this.clock() + 5 * 60 * 1000, finishedAt: null, resolvePassword: null,
      rejectPassword: null, abortController, expiryTimer: null,
    };
    this.authChallenges.set(challengeId, state);
    state.expiryTimer = setTimeout(() => this.cancelAuth(ownerUserId, challengeId), 5 * 60 * 1000);
    state.expiryTimer.unref?.();

    state.loginPromise = this._runQrAuth(state, client);
    return { challengeId, status: state.status };
  }

  async _runQrAuth(state, client) {
    try {
      await client.connect();
      const user = await client.signInUserWithQrCode(
        { apiId: Number(this.config.telegramApiId), apiHash: this.config.telegramApiHash },
        {
          qrCode: async ({ token, expires }) => {
            const encoded = token.toString('base64url');
            const url = 'tg://login?token=' + encoded;
            state.qrUrl = url;
            state.qrDataUrl = await this.qrEncoder.toDataURL(url, {
              errorCorrectionLevel: 'M', margin: 1, width: 256,
            });
            state.qrExpiresAt = new Date(expires * 1000).toISOString();
            state.status = 'QR_REQUIRED';
          },
          password: async (hint) => {
            state.status = 'PASSWORD_REQUIRED';
            state.passwordHint = typeof hint === 'string' ? hint.slice(0, 100) : null;
            return await new Promise((resolve, reject) => {
              state.resolvePassword = resolve;
              state.rejectPassword = reject;
            });
          },
          onError: async (error) => {
            state.errorCode = safeErrorCode(error);
            state.status = 'FAILED';
            return true;
          },
          abortSignal: state.abortController.signal,
        },
      );

      const sessionString = client.session.save();
      if (!sessionString) throw new Error('TELEGRAM_SESSION_SAVE_FAILED');
      this.telegramStore.saveMtprotoSession(
        state.ownerUserId,
        sessionString,
        toId(user?.id),
        typeof user?.username === 'string' ? user.username : null,
      );
      this._attachHandlers(state.ownerUserId, client);
      this.clients.set(state.ownerUserId, client);
      state.status = 'CONNECTED';
      state.qrDataUrl = null;
      state.qrUrl = null;
      state.passwordHint = null;
      state.errorCode = null;
      state.finishedAt = this.clock();
    } catch (error) {
      if (state.status !== 'FAILED' && state.status !== 'CANCELED') {
        state.status = error?.name === 'AbortError' ? 'CANCELED' : 'FAILED';
        state.qrDataUrl = null;
        state.qrUrl = null;
        state.errorCode = safeErrorCode(error);
      }
      state.finishedAt = this.clock();
      await client.disconnect().catch(() => {});
    } finally {
      if (state.expiryTimer) clearTimeout(state.expiryTimer);
      state.expiryTimer = null;
      state.resolvePassword = null;
      state.rejectPassword = null;
    }
  }

  getAuthStatus(ownerUserId, challengeId) {
    const state = this.authChallenges.get(challengeId);
    if (!state || state.ownerUserId !== ownerUserId) return null;
    if (state.expiresAt <= this.clock() && !['CONNECTED','FAILED','CANCELED'].includes(state.status)) {
      this.cancelAuth(ownerUserId, challengeId);
    }
    return {
      challengeId: state.challengeId,
      status: state.status,
      qrDataUrl: state.status === 'QR_REQUIRED' ? state.qrDataUrl : null,
      qrExpiresAt: state.qrExpiresAt,
      expiresAt: new Date(state.expiresAt).toISOString(),
      passwordHint: state.passwordHint,
      errorCode: state.errorCode,
      connected: state.status === 'CONNECTED',
    };
  }

  submitPassword(ownerUserId, challengeId, password) {
    const state = this.authChallenges.get(challengeId);
    if (!state || state.ownerUserId !== ownerUserId || state.status !== 'PASSWORD_REQUIRED' ||
        typeof state.resolvePassword !== 'function' ||
        typeof password !== 'string' || password.length < 1 || password.length > 256) {
      return false;
    }
    const resolve = state.resolvePassword;
    state.resolvePassword = null;
    state.passwordHint = null;
    state.status = 'AUTHENTICATING';
    resolve(password);
    password = '';
    return true;
  }

  cancelAuth(ownerUserId, challengeId) {
    const state = this.authChallenges.get(challengeId);
    if (!state || state.ownerUserId !== ownerUserId ||
        ['CONNECTED','FAILED','CANCELED'].includes(state.status)) return false;
    state.status = 'CANCELED';
    state.qrDataUrl = null;
    state.qrUrl = null;
    state.finishedAt = this.clock();
    if (state.expiryTimer) clearTimeout(state.expiryTimer);
    state.expiryTimer = null;
    state.abortController.abort();
    if (state.rejectPassword) state.rejectPassword(new Error('AUTH_CANCELED'));
    state.rejectPassword = null;
    state.resolvePassword = null;
    return true;
  }

  _attachHandlers(ownerUserId, client) {
    const handle = async (event) => {
      try {
        const message = event?.message;
        if (!message) return;
        const chatId = toId(event.chatId ?? message.chatId);
        if (!chatId) return;
        const sources = this.telegramStore.getEnabledSourcesByChatId('MTPROTO', chatId, ownerUserId);
        if (!sources.length) return;

        // The allowlist is checked before reading message text or other content fields.
        const text = typeof message.message === 'string' ? message.message : '';
        if (!text.trim()) return;
        const messageId = message.id;
        if (messageId == null) return;
        const messageDate = Number(message.date);
        const editDate = Number(message.editDate);
        const timestamp = Number.isFinite(messageDate) && messageDate > 0
          ? new Date(messageDate * 1000).toISOString() : new Date(this.clock()).toISOString();
        const editedAt = Number.isFinite(editDate) && editDate > 0
          ? new Date(editDate * 1000).toISOString() : null;
        const isSponsored = message.sponsored === true || message.isSponsored === true;
        for (const source of sources) {
          const nativeSourceLink = source.username
            ? 'https://t.me/' + source.username + '/' + messageId
            : null;
          const updateKey = 'mtproto:' + chatId + ':' + messageId + ':' + (editDate || messageDate || 0);
          this.ingestion.ingest({
            source, updateKey, providerMessageId: messageId, providerUpdateId: null,
            messageTimestamp: timestamp, editTimestamp: editedAt, nativeSourceLink,
            text, isSponsored,
          });
        }
      } catch {
        this.telegramStore.markConnectorStatus(ownerUserId, 'MTPROTO', 'DEGRADED', 'UPDATE_INGESTION_FAILED');
      }
    };

    client.addEventHandler(handle, new NewMessage({ incoming: true }));
    client.addEventHandler(handle, new EditedMessage({}));
  }

  async listDialogs(ownerUserId) {
    const client = this.clients.get(ownerUserId);
    if (!client) throw new Error('TELEGRAM_MTPROTO_NOT_CONNECTED');
    const dialogs = await client.getDialogs({ limit: 100, ignorePinned: true });
    const selected = new Set(this.telegramStore.listSources(ownerUserId, 'MTPROTO').map((source) => source.providerChatId));
    const results = [];
    for (const dialog of dialogs) {
      const entity = dialog?.entity;
      const className = String(entity?.className || '');
      if (!/^(Channel|Chat)$/.test(className)) continue;
      if (entity?.id == null) continue;
      const peer = className === 'Channel'
        ? new Api.PeerChannel({ channelId: entity.id })
        : new Api.PeerChat({ chatId: entity.id });
      let chatId;
      try { chatId = toId(utils.getPeerId(peer)); } catch { continue; }
      if (!chatId) continue;
      const chatType = className === 'Channel'
        ? (entity.megagroup ? 'supergroup' : 'channel') : 'group';
      results.push({
        chatId,
        chatType,
        title: String(dialog?.title || entity?.title || 'Telegram chat').slice(0, 160),
        username: typeof entity?.username === 'string' ? entity.username : null,
        selected: selected.has(chatId),
      });
    }
    return results;
  }

  async resolveJoinedChannel(ownerUserId, username) {
    const client = this.clients.get(ownerUserId);
    if (!client) throw new Error('TELEGRAM_MTPROTO_NOT_CONNECTED');
    try {
      const channel = await client.getEntity('@' + username);
      if (channel?.className !== 'Channel' || channel.megagroup || channel.left) {
        throw new Error('TELEGRAM_CHANNEL_NOT_JOINED');
      }
      const membership = await client.invoke(new Api.channels.GetParticipant({
        channel, participant: new Api.InputPeerSelf(),
      }));
      if (!['ChannelParticipant', 'ChannelParticipantSelf', 'ChannelParticipantAdmin', 'ChannelParticipantCreator']
        .includes(membership?.participant?.className)) throw new Error('TELEGRAM_CHANNEL_NOT_JOINED');
      return {
        chatId: toId(utils.getPeerId(new Api.PeerChannel({ channelId: channel.id }))),
        chatType: 'channel',
        title: String(channel.title || 'Telegram channel').slice(0, 160),
        username: channel.username || username,
      };
    } catch {
      throw new Error('TELEGRAM_CHANNEL_NOT_JOINED_OR_UNAVAILABLE');
    }
  }

  async disconnect(ownerUserId) {
    const client = this.clients.get(ownerUserId);
    this.clients.delete(ownerUserId);
    let logoutSucceeded = false;
    if (client) {
      try { logoutSucceeded = await client.logOut(); }
      catch { await client.disconnect().catch(() => {}); }
    }
    const revoked = this.telegramStore.revokeMtprotoConnector(ownerUserId);
    return { ok: revoked, telegramLogoutConfirmed: logoutSucceeded };
  }

  async stop() {
    for (const state of this.authChallenges.values()) {
      if (!['CONNECTED','FAILED','CANCELED'].includes(state.status)) {
        state.abortController.abort();
        if (state.rejectPassword) state.rejectPassword(new Error('SERVER_SHUTDOWN'));
      }
    }
    for (const client of this.clients.values()) {
      await client.disconnect().catch(() => {});
    }
    this.clients.clear();
  }
}
