import { randomUUID } from 'node:crypto';
import { Api } from 'teleproto';

const CACHE_MS = 5 * 60 * 1000;
const MAX_MEDIA_BYTES = 8 * 1024 * 1024;
const MAX_CACHED_SOURCES = 128;
const IMAGE_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);
const VIDEO_TYPES = new Set(['video/mp4', 'video/webm']);

function link(value) {
  if (!value) return null;
  try {
    const url = new URL(value);
    if (!['https:', 'http:', 'tg:'].includes(url.protocol) || !url.hostname ||
        url.username || url.password) return null;
    return url.href;
  } catch {
    return null;
  }
}

function adEntities(text, entities) {
  return (entities ?? []).flatMap((entity) => {
    const { offset, length, className } = entity;
    if (!Number.isInteger(offset) || !Number.isInteger(length) || offset < 0 ||
        length <= 0 || offset + length > text.length) return [];
    const kind = className?.replace(/^MessageEntity/, '') || '';
    const segment = text.slice(offset, offset + length);
    const destination = kind === 'TextUrl' ? link(entity.url) :
      kind === 'Url' ? link(/^[a-z]+:/i.test(segment) ? segment : 'https://' + segment) :
      kind === 'Mention' && /^@[a-z0-9_]+$/i.test(segment) ? link('https://t.me/' + segment.slice(1)) : null;
    return [{ offset, length, kind, destination }];
  });
}

function adMedia(message) {
  const assets = new Map();
  if (message.photo?.className === 'Photo') {
    assets.set('avatar', {
      type: 'image/jpeg', item: new Api.MessageMediaPhoto({ photo: message.photo }), thumb: 0,
    });
  }
  if (message.media?.className === 'MessageMediaPhoto' && message.media.photo?.className === 'Photo') {
    assets.set('media', { type: 'image/jpeg', item: message.media });
  }
  if (message.media?.className === 'MessageMediaDocument' && message.media.document?.className === 'Document') {
    const doc = message.media.document;
    const type = doc.mimeType;
    const size = Number(doc.size);
    if ((IMAGE_TYPES.has(type) || VIDEO_TYPES.has(type)) && size > 0 && size <= MAX_MEDIA_BYTES) {
      assets.set('media', {
        type, item: message.media, silent: doc.attributes?.some((item) => item.noSound === true),
      });
    }
  }
  // Keep the channel closed if Telegram sends an attachment this client cannot show.
  if (message.media && message.media.className !== 'MessageMediaEmpty' && !assets.has('media')) {
    throw new Error('TELEGRAM_AD_MEDIA_UNSUPPORTED');
  }
  return assets;
}

function publicAd(message) {
  if (!(message.randomId instanceof Uint8Array) || !message.randomId.length ||
      typeof message.title !== 'string' || typeof message.message !== 'string' ||
      typeof message.buttonText !== 'string' || !link(message.url)) {
    throw new Error('TELEGRAM_SPONSORED_RESPONSE_INVALID');
  }
  const assets = adMedia(message);
  const media = assets.get('media');
  const card = {
    id: randomUUID(),
    title: message.title,
    text: message.message,
    entities: adEntities(message.message, message.entities),
    destination: link(message.url),
    buttonText: message.buttonText,
    sponsorInfo: message.sponsorInfo || null,
    additionalInfo: message.additionalInfo || null,
    recommended: message.recommended === true,
    canReport: message.canReport === true,
    accent: Number.isInteger(message.color?.color) ? message.color.color : null,
    avatar: assets.has('avatar'),
    media: media ? { type: media.type, silent: media.silent === true } : null,
  };
  return { card, assets, randomId: Buffer.from(message.randomId), viewed: false, viewInFlight: null, reportOptions: new Map() };
}

export class TelegramSponsoredMessages {
  constructor({ clock = () => Date.now() } = {}) {
    this.clock = clock;
    this.cache = new Map();
  }

  clear(ownerUserId, sourceId) {
    for (const [key, entry] of this.cache) {
      if (entry.ownerUserId === ownerUserId && (!sourceId || entry.sourceId === sourceId)) this.cache.delete(key);
    }
  }

  async open(ownerUserId, source, client) {
    const key = ownerUserId + ':' + source.sourceId;
    const now = this.clock();
    for (const [id, entry] of this.cache) {
      if (entry.expiresAt <= now) this.cache.delete(id);
    }
    const cached = this.cache.get(key);
    if (cached?.client === client) return (await cached.pending).map(({ card }) => card);
    if (this.cache.size >= MAX_CACHED_SOURCES) this.cache.delete(this.cache.keys().next().value);
    const entry = { ownerUserId, sourceId: source.sourceId, client, expiresAt: now + CACHE_MS };
    entry.pending = this.fetchCards(source, client);
    this.cache.set(key, entry);
    try {
      entry.ads = await entry.pending;
      entry.expiresAt = this.clock() + CACHE_MS;
      return entry.ads.map(({ card }) => card);
    } catch (error) {
      if (this.cache.get(key) === entry) this.cache.delete(key);
      throw error;
    }
  }

  async fetchCards(source, client) {
    const chatId = Number(source.providerChatId);
    if (!Number.isSafeInteger(chatId) || chatId >= 0) throw new Error('TELEGRAM_CHANNEL_PEER_INVALID');
    const peer = await client.getInputEntity(chatId);
    if (peer?.className !== 'InputPeerChannel') throw new Error('TELEGRAM_CHANNEL_PEER_INVALID');
    const result = await client.invoke(new Api.messages.GetSponsoredMessages({ peer }));
    if (result?.className === 'messages.SponsoredMessagesEmpty') return [];
    if (result?.className !== 'messages.SponsoredMessages' || !Array.isArray(result.messages)) {
      throw new Error('TELEGRAM_SPONSORED_RESPONSE_INVALID');
    }
    return result.messages.map(publicAd);
  }

  ad(ownerUserId, sourceId, client, adId) {
    const entry = this.cache.get(ownerUserId + ':' + sourceId);
    if (!entry || entry.client !== client || entry.expiresAt <= this.clock()) return null;
    return entry.ads?.find(({ card }) => card.id === adId) || null;
  }

  async view(ad, client) {
    if (ad.viewed) return true;
    if (!ad.viewInFlight) {
      ad.viewInFlight = client.invoke(new Api.messages.ViewSponsoredMessage({ randomId: ad.randomId }))
        .then((reported) => {
          ad.viewed = reported === true;
          return ad.viewed;
        }).finally(() => { ad.viewInFlight = null; });
    }
    return ad.viewInFlight;
  }

  async click(ad, client, { media = false, fullscreen = false }) {
    if ((media && !ad.card.media) ||
        (fullscreen && !ad.card.media?.type.startsWith('video/'))) throw new Error('TELEGRAM_AD_CLICK_INVALID');
    return (await client.invoke(new Api.messages.ClickSponsoredMessage({
      randomId: ad.randomId, media, fullscreen,
    }))) === true;
  }

  async report(ad, client, optionId) {
    if (!ad.card.canReport) throw new Error('TELEGRAM_AD_NOT_REPORTABLE');
    const option = optionId ? ad.reportOptions.get(optionId) : Buffer.alloc(0);
    if (!option) throw new Error('TELEGRAM_REPORT_OPTION_INVALID');
    const result = await client.invoke(new Api.messages.ReportSponsoredMessage({ randomId: ad.randomId, option }));
    ad.reportOptions.clear();
    if (result?.className === 'channels.SponsoredMessageReportResultChooseOption') {
      return {
        status: 'CHOOSE_OPTION', title: result.title,
        options: result.options.map((item) => {
          const id = randomUUID();
          ad.reportOptions.set(id, item.option);
          return { id, text: item.text };
        }),
      };
    }
    if (result?.className === 'channels.SponsoredMessageReportResultReported') return { status: 'REPORTED' };
    if (result?.className === 'channels.SponsoredMessageReportResultAdsHidden') return { status: 'ADS_HIDDEN' };
    throw new Error('TELEGRAM_REPORT_RESPONSE_INVALID');
  }

  async media(ad, client, kind) {
    const media = ad.assets.get(kind);
    if (!media) return null;
    const buffer = await client.downloadMedia(media.item, { thumb: media.thumb });
    if (!(buffer instanceof Uint8Array) || buffer.length === 0 || buffer.length > MAX_MEDIA_BYTES) {
      throw new Error('TELEGRAM_AD_MEDIA_UNAVAILABLE');
    }
    return { type: media.type, data: Buffer.from(buffer.buffer, buffer.byteOffset, buffer.byteLength).toString('base64') };
  }
}
