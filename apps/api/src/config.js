import path from 'node:path';

function decodeMasterKey(raw) {
  if (!raw) throw new Error('APP_ENCRYPTION_KEY is required.');
  const key = Buffer.from(raw, 'base64');
  if (key.length !== 32 || key.toString('base64').replace(/=+$/, '') !== raw.replace(/=+$/, '')) {
    throw new Error('APP_ENCRYPTION_KEY must be a base64-encoded 32-byte key.');
  }
  return key;
}

export function loadConfig(env = process.env, options = {}) {
  const nodeEnv = env.NODE_ENV || 'development';
  const requireKey = options.requireKey !== false;
  const encryptionKey = env.APP_ENCRYPTION_KEY
    ? decodeMasterKey(env.APP_ENCRYPTION_KEY)
    : (requireKey ? decodeMasterKey('') : null);
  const setupAccessKey = env.SETUP_ACCESS_KEY || null;
  const auth0Domain = env.AUTH0_DOMAIN || null;
  const auth0Audience = env.AUTH0_AUDIENCE || null;
  const legacyOwnerClaimSubject = env.LEGACY_OWNER_CLAIM_SUBJECT || null;
  if (legacyOwnerClaimSubject && (typeof legacyOwnerClaimSubject !== 'string' || legacyOwnerClaimSubject.length > 512)) {
    throw new Error('LEGACY_OWNER_CLAIM_SUBJECT is invalid.');
  }
  if ((auth0Domain && !auth0Audience) || (!auth0Domain && auth0Audience)) {
    throw new Error('AUTH0_DOMAIN and AUTH0_AUDIENCE must be configured together.');
  }
  if (auth0Domain) {
    let parsed;
    try { parsed = new URL('https://' + auth0Domain); } catch { /* Invalid domain. */ }
    if (!parsed || parsed.hostname !== auth0Domain || parsed.origin !== 'https://' + auth0Domain || parsed.pathname !== '/') {
      throw new Error('AUTH0_DOMAIN must be a hostname without scheme, path, query or fragment.');
    }
  }

  if (nodeEnv === 'production' && (!setupAccessKey || setupAccessKey.length < 40) && !auth0Domain) {
    throw new Error('SETUP_ACCESS_KEY is required in production and must contain at least 40 characters.');
  }

  const telegramApiIdRaw = env.TELEGRAM_API_ID || null;
  const telegramApiHash = env.TELEGRAM_API_HASH || null;
  if (Boolean(telegramApiIdRaw) !== Boolean(telegramApiHash)) {
    throw new Error('TELEGRAM_API_ID and TELEGRAM_API_HASH must be configured together.');
  }
  const telegramApiId = telegramApiIdRaw ? Number(telegramApiIdRaw) : null;
  if (telegramApiIdRaw && (!Number.isSafeInteger(telegramApiId) || telegramApiId <= 0 ||
      !/^[a-f0-9]{32}$/i.test(telegramApiHash))) {
    throw new Error('TELEGRAM_API_ID or TELEGRAM_API_HASH is invalid.');
  }

  const telegramBotToken = env.TELEGRAM_BOT_TOKEN || null;
  const telegramBotWebhookSecret = env.TELEGRAM_BOT_WEBHOOK_SECRET || null;
  const telegramBotWebhookUrl = env.TELEGRAM_BOT_WEBHOOK_URL || null;
  const anyBotSetting = Boolean(telegramBotToken || telegramBotWebhookSecret || telegramBotWebhookUrl);
  const allBotSettings = Boolean(telegramBotToken && telegramBotWebhookSecret && telegramBotWebhookUrl);
  if (anyBotSetting && !allBotSettings) {
    throw new Error('TELEGRAM_BOT_TOKEN, TELEGRAM_BOT_WEBHOOK_SECRET and TELEGRAM_BOT_WEBHOOK_URL must be configured together.');
  }
  if (telegramBotToken && !/^\d+:[A-Za-z0-9_-]{20,}$/.test(telegramBotToken)) {
    throw new Error('TELEGRAM_BOT_TOKEN format is invalid.');
  }
  if (telegramBotWebhookSecret && (!/^[A-Za-z0-9_-]{32,256}$/.test(telegramBotWebhookSecret))) {
    throw new Error('TELEGRAM_BOT_WEBHOOK_SECRET must contain 32-256 URL-safe characters.');
  }
  if (telegramBotWebhookUrl) {
    let parsed;
    try { parsed = new URL(telegramBotWebhookUrl); } catch { /* Invalid URL. */ }
    if (!parsed || parsed.protocol !== 'https:' || parsed.search || parsed.hash ||
        !parsed.pathname.endsWith('/api/v1/webhooks/telegram/bot')) {
      throw new Error('TELEGRAM_BOT_WEBHOOK_URL must be an HTTPS webhook URL ending in /api/v1/webhooks/telegram/bot.');
    }
  }

  const publicOrigin = env.PUBLIC_ORIGIN || null;
  if (nodeEnv === 'production') {
    let parsed;
    try { parsed = new URL(publicOrigin); } catch { /* Invalid or missing origin. */ }
    if (!parsed || parsed.protocol !== 'https:' || parsed.origin !== publicOrigin) {
      throw new Error('PUBLIC_ORIGIN must be an explicit HTTPS origin in production.');
    }
  }
  if (nodeEnv === 'production' && telegramBotWebhookUrl && new URL(telegramBotWebhookUrl).origin !== publicOrigin) {
    throw new Error('TELEGRAM_BOT_WEBHOOK_URL must use the configured PUBLIC_ORIGIN.');
  }

  const origins = (env.CORS_ALLOWED_ORIGINS || (nodeEnv === 'production' ? '' : 'http://127.0.0.1:5173,http://localhost:5173'))
    .split(',')
    .map((value) => value.trim())
    .filter(Boolean);
  if (nodeEnv === 'production' && origins.some((origin) => {
    try { return new URL(origin).origin !== origin || !origin.startsWith('https://'); }
    catch { return true; }
  })) {
    throw new Error('CORS_ALLOWED_ORIGINS must contain explicit HTTPS origins in production.');
  }

  return {
    nodeEnv,
    host: env.HOST || '127.0.0.1',
    port: Number.parseInt(env.PORT || '8787', 10),
    databasePath: env.DATABASE_PATH || path.resolve(process.cwd(), 'data', 'spot-guard.sqlite'),
    encryptionKey,
    setupAccessKey,
    auth0Enabled: Boolean(auth0Domain && auth0Audience),
    auth0Domain,
    auth0Audience,
    auth0IssuerBaseUrl: auth0Domain ? 'https://' + auth0Domain + '/' : null,
    legacyOwnerClaimSubject,
    allowedOrigins: new Set(origins),
    publicOrigin,
    trustProxy: env.TRUST_PROXY === 'true',
    telegramApiId,
    telegramApiHash,
    telegramMtprotoPreviewEnabled: nodeEnv !== 'production' && env.TELEGRAM_MTPROTO_PREVIEW === 'true',
    telegramBotToken,
    telegramBotWebhookSecret,
    telegramBotWebhookUrl,
    pairingTtlSeconds: 300,
    setupTokenTtlSeconds: 900,
    sessionTtlSeconds: 60 * 60 * 24 * 30,
    requestBodyLimitBytes: 16 * 1024,
  };
}
