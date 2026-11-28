export async function handleTelegramRoutes({
  req, res, pathname, config, telegram, telegramStore, store,
  limiter, readJson, sendJson, HttpError, bearerToken,
  requireCompanionSession, requireCompanionOrigin,
}) {
  if (req.method === 'POST' && pathname === '/api/v1/webhooks/telegram/bot') {
    if (!telegram) throw new HttpError(503, 'TELEGRAM_CONNECTORS_UNAVAILABLE');
    const body = await readJson(req, Math.max(config.requestBodyLimitBytes || 0, 64 * 1024));
    const accepted = await telegram.handleBotWebhook(body, req.headers['x-telegram-bot-api-secret-token']);
    if (!accepted) throw new HttpError(403, 'TELEGRAM_WEBHOOK_INVALID');
    sendJson(res, 200, { ok: true });
    return true;
  }

  if (req.method === 'GET' && pathname === '/api/v1/session/signals') {
    const session = store.getSession(bearerToken(req));
    if (!session) throw new HttpError(401, 'SESSION_INVALID_OR_EXPIRED');
    if (!session.scopes.includes('session:read')) throw new HttpError(403, 'SESSION_SCOPE_REQUIRED');
    const signals = telegram.listSignals(session.ownerUserId, 10);
    sendJson(res, 200, { ok: true, signals });
    return true;
  }

  if (!pathname.startsWith('/api/v1/companion/telegram')) return false;
  if (!telegram || !telegramStore) throw new HttpError(503, 'TELEGRAM_CONNECTORS_UNAVAILABLE');

  const isRead = req.method === 'GET';
  const session = requireCompanionSession(req, store,
    isRead ? 'companion:settings:read' : 'companion:settings:write');
  if (!isRead) requireCompanionOrigin(req, config);

  if (req.method === 'GET' && pathname === '/api/v1/companion/telegram') {
    sendJson(res, 200, { ok: true, ...telegram.getStatus(session.ownerUserId) });
    return true;
  }

  const channelView = pathname.match(/^\/api\/v1\/companion\/telegram\/sources\/([0-9a-f-]{36})\/channel$/i);
  const adAction = pathname.match(/^\/api\/v1\/companion\/telegram\/sources\/([0-9a-f-]{36})\/sponsored\/([0-9a-f-]{36})\/(view|click|report|avatar|media)$/i);
  if ((isRead && channelView) ||
      (adAction && (isRead ? ['avatar', 'media'].includes(adAction[3]) :
        req.method === 'POST' && ['view', 'click', 'report'].includes(adAction[3])))) {
    if (!limiter.allow('telegram-channel:' + session.ownerUserId, 90, 60_000)) {
      throw new HttpError(429, 'TELEGRAM_CHANNEL_RATE_LIMITED');
    }
    let options;
    if (!isRead) {
      options = await readJson(req, config.requestBodyLimitBytes);
      if ((options.media !== undefined && typeof options.media !== 'boolean') ||
          (options.fullscreen !== undefined && typeof options.fullscreen !== 'boolean') ||
          (options.optionId !== undefined &&
           (typeof options.optionId !== 'string' || !/^[0-9a-f-]{36}$/i.test(options.optionId)))) {
        throw new HttpError(400, 'TELEGRAM_AD_ACTION_INVALID');
      }
    }
    let result;
    try {
      result = channelView
        ? await telegram.openChannel(session.ownerUserId, channelView[1])
        : await telegram.sponsoredAction(session.ownerUserId, adAction[1], adAction[2], adAction[3], options);
    } catch (error) {
      const expected = /^[A-Z0-9_]+$/.test(error.message) ? error.message : 'TELEGRAM_SPONSORED_UNAVAILABLE';
      const code = expected.startsWith('TELEGRAM_') ? expected : 'TELEGRAM_SPONSORED_UNAVAILABLE';
      throw new HttpError(code === 'TELEGRAM_CHANNEL_NOT_AVAILABLE' ? 404 : 409, code);
    }
    sendJson(res, 200, { ok: true, ...result });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/v1/companion/telegram/bot/link-challenges') {
    if (!limiter.allow('telegram-bot-link:' + session.ownerUserId, 3, 10 * 60 * 1000)) {
      throw new HttpError(429, 'TELEGRAM_LINK_RATE_LIMITED');
    }
    try {
      const result = telegram.createBotLinkChallenge(session.ownerUserId);
      sendJson(res, 201, { ok: true, ...result });
    } catch (error) {
      throw new HttpError(error.message === 'TELEGRAM_BOT_API_NOT_READY' ? 503 : 409,
        error.message || 'TELEGRAM_BOT_LINK_FAILED');
    }
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/v1/companion/telegram/mtproto/qr') {
    const body = await readJson(req, config.requestBodyLimitBytes);
    if (body.acknowledgeAccountRisk !== true) {
      throw new HttpError(400, 'TELEGRAM_ACCOUNT_RISK_ACK_REQUIRED');
    }
    if (!limiter.allow('telegram-mtproto-auth:' + session.ownerUserId, 2, 10 * 60 * 1000)) {
      throw new HttpError(429, 'TELEGRAM_AUTH_RATE_LIMITED');
    }
    try {
      const result = await telegram.startMtprotoQr(session.ownerUserId);
      sendJson(res, 201, { ok: true, ...result });
    } catch (error) {
      const code = error.message || 'TELEGRAM_MTPROTO_AUTH_FAILED';
      const status = code === 'TELEGRAM_MTPROTO_NOT_CONFIGURED' ? 503 : 409;
      throw new HttpError(status, code);
    }
    return true;
  }

  const mtprotoAuthMatch = pathname.match(/^\/api\/v1\/companion\/telegram\/mtproto\/auth\/([0-9a-f-]{36})$/i);
  if (req.method === 'GET' && mtprotoAuthMatch) {
    const auth = telegram.getMtprotoAuthStatus(session.ownerUserId, mtprotoAuthMatch[1]);
    if (!auth) throw new HttpError(404, 'TELEGRAM_AUTH_CHALLENGE_NOT_FOUND');
    sendJson(res, 200, { ok: true, ...auth });
    return true;
  }

  const mtprotoPasswordMatch = pathname.match(/^\/api\/v1\/companion\/telegram\/mtproto\/auth\/([0-9a-f-]{36})\/password$/i);
  if (req.method === 'POST' && mtprotoPasswordMatch) {
    const body = await readJson(req, config.requestBodyLimitBytes);
    if (typeof body.password !== 'string' || body.password.length < 1 || body.password.length > 256) {
      throw new HttpError(400, 'TELEGRAM_2FA_PASSWORD_INVALID');
    }
    const accepted = telegram.submitMtprotoPassword(session.ownerUserId, mtprotoPasswordMatch[1], body.password);
    body.password = '';
    if (!accepted) throw new HttpError(409, 'TELEGRAM_2FA_NOT_REQUESTED');
    sendJson(res, 202, { ok: true, status: 'AUTHENTICATING' });
    return true;
  }

  const mtprotoCancelMatch = pathname.match(/^\/api\/v1\/companion\/telegram\/mtproto\/auth\/([0-9a-f-]{36})\/cancel$/i);
  if (req.method === 'POST' && mtprotoCancelMatch) {
    const canceled = telegram.cancelMtprotoAuth(session.ownerUserId, mtprotoCancelMatch[1]);
    if (!canceled) throw new HttpError(404, 'TELEGRAM_AUTH_CHALLENGE_NOT_FOUND');
    sendJson(res, 200, { ok: true, status: 'CANCELED' });
    return true;
  }

  if (req.method === 'GET' && pathname === '/api/v1/companion/telegram/mtproto/dialogs') {
    try {
      const dialogs = await telegram.listMtprotoDialogs(session.ownerUserId);
      sendJson(res, 200, { ok: true, dialogs });
    } catch (error) {
      throw new HttpError(409, error.message || 'TELEGRAM_DIALOGS_UNAVAILABLE');
    }
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/v1/companion/telegram/mtproto/sources') {
    const body = await readJson(req, config.requestBodyLimitBytes);
    if (typeof body.chatId !== 'string' || !/^-?\d{1,32}$/.test(body.chatId) ||
        typeof body.enabled !== 'boolean') {
      throw new HttpError(400, 'TELEGRAM_SOURCE_INVALID');
    }
    let dialogs;
    try {
      dialogs = await telegram.listMtprotoDialogs(session.ownerUserId);
    } catch (error) {
      throw new HttpError(409, error.message || 'TELEGRAM_DIALOGS_UNAVAILABLE');
    }
    const selectedDialog = dialogs.find((dialog) => dialog.chatId === body.chatId);
    if (!selectedDialog) throw new HttpError(400, 'TELEGRAM_SOURCE_NOT_IN_ACCOUNT_DIALOGS');
    const source = telegramStore.upsertMtprotoSource(session.ownerUserId, {
      chatId: selectedDialog.chatId, chatType: selectedDialog.chatType,
      title: selectedDialog.title, username: selectedDialog.username, enabled: body.enabled,
    });
    if (!source) throw new HttpError(400, 'TELEGRAM_SOURCE_INVALID');
    if (!source.enabled) telegram.clearSponsored?.(session.ownerUserId, source.sourceId);
    sendJson(res, 200, { ok: true, source });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/v1/companion/telegram/mtproto/channels') {
    if (!limiter.allow('telegram-channel-selection:' + session.ownerUserId, 8, 60_000)) {
      throw new HttpError(429, 'TELEGRAM_CHANNEL_RATE_LIMITED');
    }
    const body = await readJson(req, config.requestBodyLimitBytes);
    const username = typeof body.username === 'string' && body.username.trim().replace(/^@/, '');
    if (!username || !/^[a-z][a-z0-9_]{3,31}$/i.test(username)) {
      throw new HttpError(400, 'TELEGRAM_CHANNEL_USERNAME_INVALID');
    }
    let selected;
    try {
      selected = await telegram.resolveJoinedMtprotoChannel(session.ownerUserId, username);
    } catch (error) {
      throw new HttpError(409, error.message || 'TELEGRAM_CHANNEL_NOT_JOINED_OR_UNAVAILABLE');
    }
    const source = telegramStore.upsertMtprotoSource(session.ownerUserId, { ...selected, enabled: true });
    if (!source) throw new HttpError(400, 'TELEGRAM_SOURCE_INVALID');
    sendJson(res, 200, { ok: true, source });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/v1/companion/telegram/mtproto/disconnect') {
    const result = await telegram.disconnectMtproto(session.ownerUserId);
    sendJson(res, 200, { ok: true, ...result });
    return true;
  }

  const sourceEnableMatch = pathname.match(/^\/api\/v1\/companion\/telegram\/sources\/([0-9a-f-]{36})\/enabled$/i);
  if (req.method === 'POST' && sourceEnableMatch) {
    const body = await readJson(req, config.requestBodyLimitBytes);
    if (typeof body.enabled !== 'boolean') throw new HttpError(400, 'TELEGRAM_SOURCE_STATE_INVALID');
    const source = telegramStore.setSourceEnabled(session.ownerUserId, sourceEnableMatch[1], body.enabled);
    if (!source) throw new HttpError(404, 'TELEGRAM_SOURCE_NOT_FOUND_OR_UNAVAILABLE');
    if (!source.enabled) telegram.clearSponsored?.(session.ownerUserId, source.sourceId);
    sendJson(res, 200, { ok: true, source });
    return true;
  }

  const sourceDeleteMatch = pathname.match(/^\/api\/v1\/companion\/telegram\/sources\/([0-9a-f-]{36})$/i);
  if (req.method === 'DELETE' && sourceDeleteMatch) {
    const removed = telegramStore.revokeSource(session.ownerUserId, sourceDeleteMatch[1]);
    if (!removed) throw new HttpError(404, 'TELEGRAM_SOURCE_NOT_FOUND');
    telegram.clearSponsored?.(session.ownerUserId, sourceDeleteMatch[1]);
    sendJson(res, 200, { ok: true, revoked: true });
    return true;
  }

  if (req.method === 'GET' && pathname === '/api/v1/companion/telegram/signals') {
    sendJson(res, 200, { ok: true, signals: telegram.listSignals(session.ownerUserId, 50) });
    return true;
  }

  const signalDismissMatch = pathname.match(/^\/api\/v1\/companion\/telegram\/signals\/([0-9a-f-]{36})\/dismiss$/i);
  if (req.method === 'POST' && signalDismissMatch) {
    const dismissed = telegramStore.dismissSignal(session.ownerUserId, signalDismissMatch[1]);
    if (!dismissed) throw new HttpError(404, 'TELEGRAM_SIGNAL_NOT_FOUND');
    sendJson(res, 200, { ok: true, dismissed: true });
    return true;
  }

  throw new HttpError(404, 'TELEGRAM_ROUTE_NOT_FOUND');
}
