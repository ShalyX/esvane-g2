import { parseTelegramContent } from './telegram-parser.js';

export class TelegramIngestionService {
  constructor({ telegramStore, clock = () => Date.now() }) {
    this.telegramStore = telegramStore;
    this.clock = clock;
  }

  ingest({ source, updateKey, providerMessageId, providerUpdateId = null,
    messageTimestamp, editTimestamp = null, nativeSourceLink = null,
    text, isSponsored = false }) {
    if (!source || source.enabled !== true || source.status !== 'ACTIVE') {
      return { ok: false, ignored: true, reason: 'SOURCE_NOT_ENABLED' };
    }
    if (typeof updateKey !== 'string' || !updateKey || updateKey.length > 256 ||
        providerMessageId == null || typeof text !== 'string' || !text.trim()) {
      return { ok: false, ignored: true, reason: 'EVENT_INVALID_OR_EMPTY' };
    }

    const parsed = parseTelegramContent({ text, sponsored: isSponsored });
    return this.telegramStore.ingestSignal({
      source,
      updateKey,
      providerMessageId: String(providerMessageId),
      providerUpdateId: providerUpdateId == null ? null : String(providerUpdateId),
      messageTimestamp: messageTimestamp || new Date(this.clock()).toISOString(),
      editTimestamp,
      nativeSourceLink,
      parsed,
    });
  }
}
