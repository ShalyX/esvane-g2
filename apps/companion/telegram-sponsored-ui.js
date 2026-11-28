const TELEGRAM_HOST = /(^|\.)(telegram\.(org|me|dog)|t\.me|te\.?legra\.ph|graph\.org|fragment\.com|telesco\.pe)$/i;

function button(text, action, className = 'small-button') {
  const node = document.createElement('button');
  node.type = 'button';
  node.className = className;
  node.textContent = text;
  node.addEventListener('click', action);
  return node;
}

function renderText(node, ad, openLink) {
  const edges = [...new Set([0, ad.text.length, ...ad.entities.flatMap(({ offset, length }) => [offset, offset + length])])]
    .sort((left, right) => left - right);
  for (let index = 1; index < edges.length; index += 1) {
    const start = edges[index - 1];
    const end = edges[index];
    const entities = ad.entities.filter(({ offset, length }) => offset <= start && offset + length >= end);
    const destination = entities.find((entity) => entity.destination)?.destination;
    const text = ad.text.slice(start, end);
    let part = destination
      ? button(text, () => openLink(destination), 'telegram-ad-link')
      : document.createTextNode(text);
    for (const kind of entities.map((entity) => entity.kind)) {
      const tag = { Bold: 'strong', Italic: 'em', Underline: 'u', Strike: 's',
        Code: 'code', Pre: 'code', Blockquote: 'q' }[kind];
      if (!tag) continue;
      const wrapper = document.createElement(tag);
      wrapper.append(part);
      part = wrapper;
    }
    node.append(part);
  }
}

function reportWhenTextShown(root, title, body, post, signal) {
  let shown = new Set();
  let reporting = false;
  let layoutSize = 0;
  let frame;
  const check = () => {
    if (signal.aborted || reporting || document.hidden || !root.open) return;
    const bounds = root.getBoundingClientRect();
    const top = Math.max(0, bounds.top);
    const bottom = Math.min(window.innerHeight, bounds.bottom);
    const boxes = [title, body].flatMap((node) => {
      const range = document.createRange();
      range.selectNodeContents(node);
      return [...range.getClientRects()].filter((box) => box.height > 0 && box.width > 0);
    });
    if (layoutSize !== boxes.length) { shown.clear(); layoutSize = boxes.length; }
    for (const [index, box] of boxes.entries()) {
      if (box.top >= top - 1 && box.bottom <= bottom + 1) shown.add(index);
    }
    if (boxes.length && shown.size === boxes.length) {
      reporting = true;
      void post('view').catch(() => { reporting = false; });
    }
  };
  const schedule = () => { cancelAnimationFrame(frame); frame = requestAnimationFrame(check); };
  root.addEventListener('scroll', schedule, { passive: true, signal });
  window.addEventListener('resize', () => { shown = new Set(); schedule(); }, { signal });
  document.addEventListener('visibilitychange', schedule, { signal });
  signal.addEventListener('abort', () => cancelAnimationFrame(frame), { once: true });
  schedule();
}

export async function renderSponsoredCard({ ad, root, managementRequest, sourcePath, status, signal }) {
  const path = sourcePath + '/sponsored/' + ad.id + '/';
  const post = (action, values = {}) => managementRequest(path + action, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(values), signal,
  });
  const openLink = async (destination, flags = {}) => {
    if (signal.aborted) return;
    const url = new URL(destination);
    if (url.protocol !== 'tg:' && !TELEGRAM_HOST.test(url.hostname) &&
        !window.confirm('Open this sponsored link on ' + url.hostname + '?')) return;
    const popup = url.protocol === 'tg:' ? null : window.open('about:blank', '_blank');
    if (url.protocol !== 'tg:' && !popup) {
      status('Allow the browser to open the sponsored link.', 'error');
      return;
    }
    if (popup) popup.opener = null;
    try {
      await post('click', flags);
      if (popup) popup.location.href = url.href;
      else window.location.href = url.href;
    } catch {
      popup?.close();
      status('Telegram could not acknowledge the sponsored click. Reopen the source and try again.', 'error');
    }
  };

  const card = document.createElement('article');
  card.className = 'signal-card telegram-ad';
  if (ad.accent !== null) card.dataset.accent = String(ad.accent);
  const header = document.createElement('div');
  header.className = 'signal-card-head';
  const title = button(ad.title, () => openLink(ad.destination), 'telegram-ad-link');
  const label = document.createElement('span');
  label.className = 'signal-status';
  label.textContent = ad.recommended ? 'Recommended' : 'Sponsored';
  header.append(title, label);
  const body = document.createElement('p');
  body.className = 'telegram-ad-text';
  renderText(body, ad, openLink);
  card.append(header, body);
  const asset = async (kind) => {
    const { type, data } = await managementRequest(path + kind, { signal });
    return 'data:' + type + ';base64,' + data;
  };
  if (ad.avatar) {
    const image = document.createElement('img');
    image.src = await asset('avatar');
    image.alt = '';
    image.className = 'telegram-ad-avatar';
    const avatar = button('', () => openLink(ad.destination));
    avatar.setAttribute('aria-label', ad.title);
    avatar.append(image);
    header.prepend(avatar);
  }
  const actions = document.createElement('div');
  actions.className = 'signal-actions';
  const media = document.createElement('div');
  media.className = 'telegram-ad-media';
  if (ad.media) {
    const isVideo = ad.media.type.startsWith('video/');
    const player = document.createElement(isVideo ? 'video' : 'img');
    player.src = await asset('media');
    if (isVideo) {
      player.controls = true;
      player.playsInline = true;
      player.muted = ad.media.silent;
    } else player.alt = ad.title;
    player.addEventListener('click', async () => {
      const fullscreen = document.fullscreenElement === media;
      if (isVideo && !ad.media.silent && !fullscreen) {
        try {
          await media.requestFullscreen();
          await post('click', { media: true });
        } catch {
          status('The sponsored video could not be opened in fullscreen.', 'error');
        }
        return;
      }
      await openLink(ad.destination, { media: true, fullscreen });
    }, { signal });
    const expand = isVideo && button('Expand video', () => {
      void media.requestFullscreen().catch(() => status('Fullscreen is unavailable.', 'error'));
    });
    media.append(player);
    if (expand) media.append(expand);
    card.append(media);
  }
  actions.append(button(ad.buttonText, () =>
    openLink(ad.destination, { fullscreen: document.fullscreenElement === media })));
  // Keep the advertiser action reachable from the expanded player.
  if (ad.media?.type.startsWith('video/')) media.append(actions);
  else card.append(actions);

  if (ad.sponsorInfo || ad.additionalInfo) {
    const details = document.createElement('details');
    const summary = document.createElement('summary');
    summary.textContent = 'Sponsor info';
    details.append(summary, [ad.sponsorInfo, ad.additionalInfo].filter(Boolean).join('\n\n'));
    card.append(details);
  }
  if (ad.canReport) {
    const choices = document.createElement('div');
    async function report(optionId) {
      try {
        const result = await post('report', optionId ? { optionId } : {});
        choices.replaceChildren();
        if (result.status === 'CHOOSE_OPTION') {
          choices.append(result.title, ...result.options.map((item) => button(item.text, () => report(item.id))));
        } else {
          status(result.status === 'ADS_HIDDEN' ? 'Telegram has hidden sponsored messages.' : 'Report sent to Telegram.', 'success');
          if (result.status === 'ADS_HIDDEN') card.remove();
        }
      } catch {
        status('Telegram could not process the sponsored-message report.', 'error');
      }
    }
    card.append(button('Report sponsored message', () => report()), choices);
  }
  return { card, observe: () => reportWhenTextShown(root, title, body, post, signal) };
}
