import { renderSponsoredCard } from './telegram-sponsored-ui.js';

export function createTelegramUi({ managementRequest, status, onUseSignal, onSignalsLoaded }) {
  const refreshButton = document.querySelector('#telegram-refresh-button');
  const botStatus = document.querySelector('#bot-api-status');
  const botNextStep = document.querySelector('#bot-next-step');
  const botLinkButton = document.querySelector('#bot-link-button');
  const botLinkInstructions = document.querySelector('#bot-link-instructions');
  const botRefreshButton = document.querySelector('#bot-refresh-button');
  const botSourcesList = document.querySelector('#bot-sources-list');
  const mtprotoStatus = document.querySelector('#mtproto-status');
  const mtprotoControls = document.querySelector('#mtproto-controls');
  const mtprotoRiskAck = document.querySelector('#mtproto-risk-ack');
  const mtprotoConnectButton = document.querySelector('#mtproto-connect-button');
  const mtprotoQrPanel = document.querySelector('#mtproto-qr-panel');
  const mtprotoQr = document.querySelector('#mtproto-qr');
  const mtprotoAuthStatus = document.querySelector('#mtproto-auth-status');
  const mtprotoPasswordForm = document.querySelector('#mtproto-password-form');
  const mtprotoPasswordInput = document.querySelector('#mtproto-password');
  const mtprotoPasswordSubmit = document.querySelector('#mtproto-password-submit');
  const mtprotoRefreshDialogsButton = document.querySelector('#mtproto-refresh-dialogs-button');
  const mtprotoDisconnectButton = document.querySelector('#mtproto-disconnect-button');
  const mtprotoCancelAuthButton = document.querySelector('#mtproto-cancel-auth-button');
  const mtprotoDialogsList = document.querySelector('#mtproto-dialogs-list');
  const channelForm = document.querySelector('#mtproto-channel-form');
  const channelUsername = document.querySelector('#mtproto-channel-username');
  const signalsList = document.querySelector('#telegram-signals-list');
  const signalCount = document.querySelector('#telegram-signal-count');
  const channelView = document.querySelector('#telegram-channel-view');
  const channelTitle = document.querySelector('#telegram-channel-title');
  const channelContent = document.querySelector('#telegram-channel-content');

  let currentSummary = null;
  let selectedSignalId = null;
  let currentDialogs = [];
  let authChallengeId = null;
  let polling = false;
  let channelController = null;
  document.querySelector('#telegram-channel-close').addEventListener('click', () => channelView.close());
  channelView.addEventListener('close', () => {
    if (channelView.open) return;
    channelController?.abort();
    channelController = null;
    channelContent.replaceChildren();
  });

  async function openChannel(sourceId) {
    channelController?.abort();
    channelController = new AbortController();
    const { signal } = channelController;
    const sourcePath = '/api/v1/companion/telegram/sources/' + sourceId;
    channelTitle.textContent = 'Telegram channel';
    channelContent.textContent = 'Loading channel signals and Telegram sponsored messages…';
    if (!channelView.open) channelView.showModal();
    try {
      const context = await managementRequest(sourcePath + '/channel', { signal });
      const ads = await Promise.all(context.ads.map((ad) => renderSponsoredCard({
        ad, root: channelView, managementRequest, sourcePath, status, signal,
      })));
      if (signal.aborted) return;
      channelTitle.textContent = context.source.displayName;
      renderSignals(context.signals, channelContent);
      for (const { card, observe } of ads) {
        channelContent.append(card);
        observe();
      }
    } catch {
      if (!signal.aborted) channelContent.textContent = 'This channel is temporarily unavailable. Reopen it to try again.';
    }
  }

  async function load() {
    const summary = await managementRequest('/api/v1/companion/telegram');
    currentSummary = summary;
    if (channelView.open && (summary.mtproto?.policyBlocked || !summary.mtproto?.connected)) channelView.close();
    renderConnectorStatus(summary);
    renderSources();
    renderSignals(summary.signals || []);
    renderDialogs();
    onSignalsLoaded();
    return summary;
  }

  function renderConnectorStatus(summary) {
    const bot = summary.botApi || {};
    const mtproto = summary.mtproto || {};
    botStatus.textContent = bot.identityLinked
      ? 'Linked' + (bot.botUsername ? ' - @' + bot.botUsername : '')
      : bot.configured && bot.status === 'READY' ? 'Ready to link' : 'Unavailable';
    botLinkButton.disabled = !bot.configured || bot.status !== 'READY';
    botLinkButton.hidden = botLinkButton.disabled;
    botLinkButton.classList.toggle('quiet-button', Boolean(bot.identityLinked));
    botLinkButton.textContent = bot.identityLinked ? 'Get a new link command' : 'Get link command';
    botNextStep.textContent = bot.identityLinked
      ? 'Paste or forward a signal to the bot, or add it to a channel/group. Refresh to see new sources and signals.'
      : 'Link Telegram, then paste or forward signals to the bot. Channels and groups are optional.';

    if (!bot.configured) {
      botLinkInstructions.hidden = false;
      botLinkInstructions.textContent = 'The Esvane bot is unavailable.';
    } else if (bot.identityLinked) {
      botLinkInstructions.hidden = true;
    } else if (!botLinkInstructions.textContent.startsWith('Open @')) {
      botLinkInstructions.hidden = true;
    }

    mtprotoStatus.textContent = mtproto.policyBlocked ? 'Optional - disabled by privacy policy' : mtproto.connected
      ? mtproto.connector?.telegramUsername ? '@' + mtproto.connector.telegramUsername + ' connected' : 'Connected'
      : mtproto.configured ? 'Not connected' : 'Unavailable';
    mtprotoControls.hidden = !mtproto.connected && (mtproto.policyBlocked || !mtproto.configured);
    mtprotoConnectButton.disabled = mtproto.policyBlocked || !mtproto.configured || mtproto.connected || polling || Boolean(authChallengeId);
    mtprotoConnectButton.hidden = mtproto.connected;
    mtprotoRefreshDialogsButton.disabled = mtproto.policyBlocked || !mtproto.connected;
    mtprotoDisconnectButton.disabled = !mtproto.connected;
    channelForm.hidden = !mtproto.connected;
  }

  function renderSources() {
    const sources = currentSummary?.sources || [];
    renderSourceList(botSourcesList, sources.filter((source) => source.connectorType === 'BOT_API'));
  }

  function renderSourceList(container, sources) {
    container.replaceChildren();
    if (!sources.length) {
      const empty = document.createElement('p');
      empty.className = 'empty-alerts';
      empty.textContent = 'No sources discovered yet.';
      container.append(empty);
      return;
    }
    for (const source of sources) {
      const card = document.createElement('article');
      card.className = 'source-card';
      const head = document.createElement('div');
      head.className = 'source-card-head';
      const title = document.createElement('strong');
      title.textContent = source.displayName || 'Telegram source';
      const state = document.createElement('span');
      state.className = 'signal-status';
      state.textContent = source.enabled ? 'Monitoring' : source.status === 'PAUSED' ? 'Paused' : 'Not monitoring';
      head.append(title, state);

      const meta = document.createElement('div');
      meta.className = 'source-meta';
      meta.textContent = source.chatType.replaceAll('_', ' ').toLowerCase() +
        (source.username ? ' - @' + source.username : '');
      card.append(head, meta);

      if (source.visibilityStatus === 'PARTIAL') {
        const warning = document.createElement('p');
        warning.className = 'source-warning';
        warning.textContent = 'Telegram’s privacy settings may limit the bot to commands and replies in this group.';
        card.append(warning);
      } else if (source.visibilityStatus === 'DISCONNECTED') {
        const warning = document.createElement('p');
        warning.className = 'source-warning';
        warning.textContent = 'Bot is no longer a member of this chat. Re-add it before monitoring can resume.';
        card.append(warning);
      }

      const actions = document.createElement('div');
      actions.className = 'source-actions';
      const unavailable = source.status === 'DISCONNECTED' || source.status === 'REVOKED' ||
        source.visibilityStatus === 'DISCONNECTED';
      const toggle = document.createElement('button');
      toggle.type = 'button';
      toggle.className = 'small-button';
      toggle.textContent = source.enabled ? 'Pause source' : 'Enable source';
      toggle.disabled = unavailable;
      toggle.addEventListener('click', async () => {
        toggle.disabled = true;
        try {
          await managementRequest('/api/v1/companion/telegram/sources/' + source.sourceId + '/enabled', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ enabled: !source.enabled }),
          });
          await load();
          status(source.enabled ? 'Telegram source paused.' : 'Telegram source enabled. Only new selected-source messages will be processed.', 'success');
        } catch (error) {
          status('Could not update Telegram source: ' + error.message, 'error');
        } finally {
          toggle.disabled = false;
        }
      });
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'small-button remove-button';
      remove.textContent = 'Revoke';
      remove.addEventListener('click', async () => {
        if (!window.confirm('Revoke this source and clear its retained signal content?')) return;
        remove.disabled = true;
        try {
          await managementRequest('/api/v1/companion/telegram/sources/' + source.sourceId, { method: 'DELETE' });
          await load();
          status('Source revoked. Its retained signal content was cleared.', 'success');
        } catch (error) {
          status('Could not revoke Telegram source: ' + error.message, 'error');
        } finally {
          remove.disabled = false;
        }
      });
      actions.append(toggle, remove);
      card.append(actions);
      container.append(card);
    }
  }

  function renderSignals(signals, container = signalsList) {
    container.replaceChildren();
    const inDesk = container === signalsList;
    if (inDesk) signalCount.textContent = signals.length + (signals.length === 1 ? ' signal' : ' signals');
    if (!signals.length) {
      const empty = document.createElement('p');
      empty.className = 'empty-alerts';
      empty.textContent = 'Waiting for a signal from your selected sources.';
      container.append(empty);
      return;
    }
    const selected = signals.find(signal => signal.signalId === selectedSignalId) || signals[0];
    const older = document.createElement('details');
    older.className = 'signal-archive';
    if (inDesk && signals.length > 1) {
      const summary = document.createElement('summary');
      summary.textContent = 'More signals (' + (signals.length - 1) + ')';
      older.append(summary);
    }
    for (const signal of inDesk ? [selected, ...signals.filter(signal => signal !== selected)] : signals) {
      const card = document.createElement('article');
      card.className = 'signal-card';
      const head = document.createElement('div');
      head.className = 'signal-card-head';
      const title = document.createElement('strong');
      title.textContent = signal.sourceName;
      const state = document.createElement('span');
      state.className = 'signal-status';
      state.textContent = signal.isSponsored ? 'Sponsored'
        : signal.status === 'NEEDS_REVIEW' && !signal.sourceViewRequired ? 'Needs review' : '';
      state.hidden = !state.textContent;
      head.append(title, state);

      const meta = document.createElement('div');
      meta.className = 'signal-meta';
      const date = signal.messageTimestamp
        ? new Date(signal.messageTimestamp).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })
        : 'Unknown time';
      if (typeof signal.nativeSourceLink === 'string' && signal.nativeSourceLink.startsWith('https://t.me/')) {
        const dateText = document.createElement('span');
        dateText.textContent = date + ' · ';
        const sourceLink = document.createElement('a');
        sourceLink.href = signal.nativeSourceLink;
        sourceLink.target = '_blank';
        sourceLink.rel = 'noreferrer';
        sourceLink.textContent = 'Open source';
        meta.append(dateText, sourceLink);
      } else {
        meta.textContent = date + ' · private source';
      }
      card.append(head, meta);

      const fields = document.createElement('div');
      fields.className = 'signal-fields';
      const orderValues = [
        ['Pair', signal.symbol || '—'],
        ['Side', signal.side === 'BUY' ? 'Buy' : signal.side === 'SELL' ? 'Sell' : '—'],
        ['Entry', signal.entryPrice || '—'],
      ];
      const originalValues = [
        ['STOP', signal.stopPrice || '—'],
        ['TARGETS', (signal.targets || []).join(', ') || '—'],
        ['TIMEFRAME', signal.timeframe || '—'],
      ];
      for (const [label, value] of [...orderValues, ...originalValues]) {
        const field = document.createElement('div');
        field.className = 'signal-field';
        const caption = document.createElement('small');
        caption.textContent = label;
        const content = document.createElement('strong');
        content.textContent = value;
        field.append(caption, content);
        fields.append(field);
      }
      if (inDesk && signal.symbol && signal.side && signal.entryPrice) {
        const reading = document.createElement('p');
        reading.className = 'signal-reading';
        const [whole, decimals] = signal.entryPrice.split('.');
        reading.textContent = (signal.side === 'BUY' ? 'Buy ' : 'Sell ') + signal.symbol + ' at ' +
          whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',') + (decimals ? '.' + decimals : '');
        card.append(reading);
      } else if (!inDesk || !signal.sourceViewRequired && !signal.isSponsored) {
        card.append(fields);
      }

      const original = document.createElement('details');
      original.className = 'signal-original';
      const originalLabel = document.createElement('summary');
      originalLabel.textContent = 'Original message';
      original.append(originalLabel);
      if (signal.excerpt) {
        const excerpt = document.createElement('p');
        excerpt.className = 'signal-excerpt';
        excerpt.textContent = signal.excerpt;
        (inDesk ? original : card).append(excerpt);
      }
      if (inDesk && originalValues.some(([, value]) => value !== '—')) {
        const additional = document.createElement('p');
        additional.className = 'signal-meta';
        additional.textContent = originalValues.filter(([, value]) => value !== '—')
          .map(([label, value]) => label + ' ' + value).join(' · ');
        original.append(additional);
      }
      if (signal.reviewReason) {
        const reason = document.createElement('p');
        reason.className = 'source-warning';
        reason.textContent = signal.isSponsored ? 'Sponsored messages can’t create drafts.' :
          'Check the original message before entering this order manually.';
        card.append(reason);
      }

      const actions = document.createElement('div');
      actions.className = 'signal-actions';
      if (signal.sourceViewRequired) {
        const view = document.createElement('button');
        view.type = 'button';
        view.className = 'small-button';
        view.textContent = 'Open channel';
        view.addEventListener('click', () => openChannel(signal.sourceId));
        actions.append(view);
      } else if (signal.status === 'READY_FOR_ORDER_DRAFT' && !signal.isSponsored) {
        const use = document.createElement('button');
        use.type = 'button';
        use.className = 'small-button use-signal-button';
        use.textContent = 'Use signal';
        use.addEventListener('click', () => {
          if (container === channelContent) channelView.close();
          if (selectedSignalId !== signal.signalId) {
            selectedSignalId = signal.signalId;
            if (inDesk && signal !== selected) renderSignals(signals);
          }
          onUseSignal(signal);
        });
        actions.append(use);
      }
      const dismiss = document.createElement('button');
      dismiss.type = 'button';
      dismiss.className = 'quiet-button remove-button';
      dismiss.textContent = 'Dismiss';
      dismiss.addEventListener('click', async () => {
        dismiss.disabled = true;
        try {
          await managementRequest('/api/v1/companion/telegram/signals/' + signal.signalId + '/dismiss', {
            method: 'POST',
          });
          if (container === channelContent) await openChannel(signal.sourceId);
          await load();
          status('Signal dismissed and its retained content cleared.', 'success');
        } catch (error) {
          status('Could not dismiss signal: ' + error.message, 'error');
        } finally {
          dismiss.disabled = false;
        }
      });
      actions.append(dismiss);
      card.append(actions);
      if (inDesk && original.children.length > 1) card.append(original);
      (inDesk && signal !== selected ? older : container).append(card);
    }
    if (inDesk && signals.length > 1) container.append(older);
  }

  async function createBotLink() {
    botLinkButton.disabled = true;
    try {
      const result = await managementRequest('/api/v1/companion/telegram/bot/link-challenges', {
        method: 'POST',
      });
      botLinkInstructions.replaceChildren();
      const intro = document.createElement('span');
      intro.textContent = 'Open @' + result.botUsername + ' in Telegram and send this one-time command in its private chat:';
      const command = document.createElement('code');
      command.textContent = result.command;
      const expiry = document.createElement('span');
      expiry.textContent = 'Expires ' + new Date(result.expiresAt).toLocaleTimeString() + '. The bot will not reply. After linking, add it to each channel or group you choose.';
      botLinkInstructions.append(intro, command, expiry);
      botLinkInstructions.hidden = false;
      status('Private Telegram link command created. Send it to the Esvane bot, then refresh the source list.', 'success');
    } catch (error) {
      status('Could not create Bot API link command: ' + error.message, 'error');
    } finally {
      if (currentSummary) renderConnectorStatus(currentSummary);
      else botLinkButton.disabled = false;
    }
  }

  async function refreshDialogs() {
    try {
      const result = await managementRequest('/api/v1/companion/telegram/mtproto/dialogs');
      currentDialogs = result.dialogs || [];
      renderDialogs();
    } catch (error) {
      status('Could not load Telegram conversations: ' + error.message, 'error');
    }
  }

  function renderDialogs() {
    mtprotoDialogsList.replaceChildren();
    const selectedSources = currentSummary?.sources || [];
    const savedOutsideList = selectedSources.filter((source) => source.connectorType === 'MTPROTO' &&
      !currentDialogs.some((dialog) => dialog.chatId === source.providerChatId))
      .map((source) => ({ chatId: source.providerChatId, title: source.displayName,
        chatType: source.chatType, username: source.username }));
    const dialogs = [...savedOutsideList, ...currentDialogs];
    if (!dialogs.length) {
      const empty = document.createElement('p');
      empty.className = 'empty-alerts';
      empty.textContent = currentSummary?.mtproto?.policyBlocked
        ? 'Personal Telegram access is available only in the local QA preview. The hosted companion keeps it disabled.'
        : currentSummary?.mtproto?.connected
          ? 'No groups or channels found in the first 100 conversations.'
          : 'Connect your personal account to choose conversations.';
      mtprotoDialogsList.append(empty);
      return;
    }
    for (const dialog of dialogs) {
      const existing = selectedSources.find((source) =>
        source.connectorType === 'MTPROTO' && source.providerChatId === dialog.chatId);
      const card = document.createElement('article');
      card.className = 'source-card';
      const head = document.createElement('div');
      head.className = 'source-card-head';
      const title = document.createElement('strong');
      title.textContent = dialog.title;
      const state = document.createElement('span');
      state.className = 'signal-status';
      state.textContent = existing?.enabled ? 'Monitoring' : existing ? 'Paused' : 'Not selected';
      head.append(title, state);
      const meta = document.createElement('div');
      meta.className = 'source-meta';
      meta.textContent = dialog.chatType.toUpperCase() + (dialog.username ? ' - @' + dialog.username : '');
      const action = document.createElement('button');
      action.type = 'button';
      action.className = 'small-button';
      action.textContent = existing?.enabled ? 'Pause source' : existing ? 'Resume source' : 'Select source';
      action.addEventListener('click', async () => {
        action.disabled = true;
        try {
          const requestPath = existing ? '/api/v1/companion/telegram/sources/' + existing.sourceId + '/enabled'
            : '/api/v1/companion/telegram/mtproto/sources';
          await managementRequest(requestPath, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              chatId: dialog.chatId, chatType: dialog.chatType, title: dialog.title,
              username: dialog.username, enabled: !existing?.enabled,
            }),
          });
          await load();
          await refreshDialogs();
          status(existing?.enabled ? 'Conversation paused.' : 'Conversation selected. Only new updates from this source will be monitored.', 'success');
        } catch (error) {
          status('Could not update Telegram conversation: ' + error.message, 'error');
        } finally {
          action.disabled = false;
        }
      });
      const actions = document.createElement('div');
      actions.className = 'source-actions';
      actions.append(action);
      if (existing?.enabled && dialog.chatType === 'channel') {
        const view = document.createElement('button');
        view.className = 'small-button';
        view.type = 'button';
        view.textContent = 'Open channel';
        view.addEventListener('click', () => openChannel(existing.sourceId));
        actions.append(view);
      }
      if (existing) {
        const revoke = document.createElement('button');
        revoke.type = 'button';
        revoke.className = 'small-button remove-button';
        revoke.textContent = 'Revoke source';
        revoke.addEventListener('click', async () => {
          if (!window.confirm('Revoke this conversation and clear its retained signal content?')) return;
          revoke.disabled = true;
          try {
            await managementRequest('/api/v1/companion/telegram/sources/' + existing.sourceId, { method: 'DELETE' });
            await load();
            await refreshDialogs();
            status('Conversation revoked and retained signal content cleared.', 'success');
          } catch (error) {
            status('Could not revoke conversation: ' + error.message, 'error');
          } finally {
            revoke.disabled = false;
          }
        });
        actions.append(revoke);
      }
      card.append(head, meta, actions);
      mtprotoDialogsList.append(card);
    }
  }

  channelForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    const submit = channelForm.querySelector('button[type=submit]');
    submit.disabled = true;
    try {
      const { source } = await managementRequest('/api/v1/companion/telegram/mtproto/channels', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: channelUsername.value }),
      });
      channelUsername.value = '';
      await load();
      await openChannel(source.sourceId);
    } catch (error) {
      status('Could not select the joined Telegram channel: ' + error.message, 'error');
    } finally {
      submit.disabled = false;
    }
  });

  async function pollAuthStatus() {
    if (!authChallengeId || polling) return;
    polling = true;
    mtprotoConnectButton.disabled = true;
    mtprotoCancelAuthButton.hidden = false;
    try {
      for (let attempt = 0; attempt < 180; attempt += 1) {
        const auth = await managementRequest('/api/v1/companion/telegram/mtproto/auth/' + authChallengeId);
        if (auth.qrDataUrl) {
          mtprotoQr.src = auth.qrDataUrl;
          mtprotoQr.hidden = false;
          mtprotoAuthStatus.textContent = auth.qrExpiresAt
            ? 'Scan with Telegram on a device where this account is already signed in. QR expires at ' + new Date(auth.qrExpiresAt).toLocaleTimeString() + '.'
            : 'Scan this temporary Telegram login QR code.';
        }
        if (auth.status === 'PASSWORD_REQUIRED') {
          mtprotoQr.hidden = true;
          mtprotoQr.src = '';
          mtprotoPasswordForm.hidden = false;
          mtprotoPasswordInput.focus();
          mtprotoAuthStatus.textContent = 'Telegram requires your two-step verification password. It is sent once over HTTPS and is not stored by Esvane.';
          return;
        }
        if (auth.status === 'CONNECTED') {
          authChallengeId = null;
          mtprotoQrPanel.hidden = true;
          mtprotoPasswordForm.hidden = true;
          mtprotoCancelAuthButton.hidden = true;
          await load();
          await refreshDialogs();
          status('Personal Telegram account connected. Select only the conversations you want Esvane to monitor.', 'success');
          return;
        }
        if (auth.status === 'FAILED' || auth.status === 'CANCELED') {
          authChallengeId = null;
          mtprotoAuthStatus.textContent = 'Telegram login ended: ' + (auth.errorCode || auth.status) + '. Start a new QR login to retry.';
          mtprotoQr.hidden = true;
          mtprotoPasswordForm.hidden = true;
          mtprotoCancelAuthButton.hidden = true;
          status('Telegram login did not complete: ' + (auth.errorCode || auth.status), 'error');
          return;
        }
        await new Promise((resolve) => setTimeout(resolve, 1500));
      }
      mtprotoAuthStatus.textContent = 'Login is still pending. Refresh the Telegram panel to check status.';
    } catch (error) {
      mtprotoAuthStatus.textContent = 'Could not check Telegram login: ' + error.message;
      status('Telegram login status unavailable: ' + error.message, 'error');
    } finally {
      polling = false;
      if (currentSummary) renderConnectorStatus(currentSummary);
      mtprotoCancelAuthButton.hidden = !authChallengeId;
    }
  }

  async function startMtprotoLogin() {
    if (currentSummary?.mtproto?.policyBlocked) {
      status('Personal Telegram sign-in is unavailable in the hosted companion.', 'error');
      return;
    }
    if (!mtprotoRiskAck.checked) {
      status('Acknowledge the personal-account integration risk before starting Telegram login.', 'error');
      return;
    }
    mtprotoConnectButton.disabled = true;
    try {
      const result = await managementRequest('/api/v1/companion/telegram/mtproto/qr', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ acknowledgeAccountRisk: true }),
      });
      authChallengeId = result.challengeId;
      mtprotoQrPanel.hidden = false;
      mtprotoPasswordForm.hidden = true;
      mtprotoQr.hidden = true;
      mtprotoAuthStatus.textContent = 'Preparing a temporary Telegram login QR code…';
      await pollAuthStatus();
    } catch (error) {
      status('Could not start Telegram login: ' + error.message, 'error');
      if (currentSummary) renderConnectorStatus(currentSummary);
      else mtprotoConnectButton.disabled = false;
    }
  }

  refreshButton?.addEventListener('click', async () => {
    refreshButton.disabled = true;
    try {
      await load();
      if (currentSummary?.mtproto?.connected) await refreshDialogs();
      status('Telegram sources and signals refreshed.', 'success');
    } catch (error) {
      status('Could not refresh Telegram integrations: ' + error.message, 'error');
    } finally {
      refreshButton.disabled = false;
    }
  });
  botLinkButton?.addEventListener('click', createBotLink);
  botRefreshButton?.addEventListener('click', async () => {
    try {
      await load();
      status('Bot API source list refreshed.', 'success');
    } catch (error) {
      status('Could not refresh Bot API sources: ' + error.message, 'error');
    }
  });
  mtprotoConnectButton?.addEventListener('click', startMtprotoLogin);
  mtprotoRefreshDialogsButton?.addEventListener('click', refreshDialogs);
  mtprotoPasswordForm?.addEventListener('submit', async (event) => {
    event.preventDefault();
    const password = mtprotoPasswordInput.value;
    mtprotoPasswordSubmit.disabled = true;
    try {
      await managementRequest('/api/v1/companion/telegram/mtproto/auth/' + authChallengeId + '/password', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password }),
      });
      mtprotoPasswordInput.value = '';
      mtprotoPasswordForm.hidden = true;
      mtprotoAuthStatus.textContent = 'Checking Telegram authorization…';
      await pollAuthStatus();
    } catch (error) {
      mtprotoPasswordInput.value = '';
      status('Telegram two-step verification failed: ' + error.message, 'error');
    } finally {
      mtprotoPasswordSubmit.disabled = false;
    }
  });
  mtprotoCancelAuthButton?.addEventListener('click', async () => {
    if (!authChallengeId) return;
    mtprotoCancelAuthButton.disabled = true;
    try {
      await managementRequest('/api/v1/companion/telegram/mtproto/auth/' + authChallengeId + '/cancel', {
        method: 'POST',
      });
      authChallengeId = null;
      mtprotoQrPanel.hidden = true;
      mtprotoQr.hidden = true;
      mtprotoQr.src = '';
      mtprotoCancelAuthButton.hidden = true;
      if (currentSummary) renderConnectorStatus(currentSummary);
      status('Telegram login canceled.', 'idle');
    } catch (error) {
      status('Could not cancel Telegram login: ' + error.message, 'error');
    } finally {
      mtprotoCancelAuthButton.disabled = false;
    }
  });
  mtprotoDisconnectButton?.addEventListener('click', async () => {
    if (!window.confirm('Disconnect this Telegram account from Esvane? The local encrypted session and selected-source signal content will be cleared.')) return;
    mtprotoDisconnectButton.disabled = true;
    try {
      const result = await managementRequest('/api/v1/companion/telegram/mtproto/disconnect', {
        method: 'POST',
      });
      authChallengeId = null;
      currentDialogs = [];
      mtprotoQr.src = '';
      mtprotoQrPanel.hidden = true;
      await load();
      status(result.telegramLogoutConfirmed
        ? 'Telegram account disconnected and the local session cleared.'
        : 'Local Telegram session cleared. If Telegram could not confirm logout, revoke Esvane from Telegram Active Sessions too.',
        'success');
    } catch (error) {
      status('Could not disconnect Telegram: ' + error.message, 'error');
    } finally {
      mtprotoDisconnectButton.disabled = false;
    }
  });

  return { load, refreshDialogs, getSignal: id => currentSummary?.signals?.find(signal => signal.signalId === id) };
}
