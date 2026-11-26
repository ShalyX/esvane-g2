export const TELEGRAM_PARSER_VERSION = '1.0.0';

const QUOTE_ASSETS = '(?:USDT|USDC|FDUSD|BTC|ETH|BNB)';
const PAIR_PATTERNS = [
  { id: 'PAIR_SLASH', regex: new RegExp('(?:^|[^A-Z0-9])([A-Z0-9]{2,12})\\s*[/\\-]\\s*' + QUOTE_ASSETS + '(?=$|[^A-Z0-9])', 'g') },
  { id: 'PAIR_COMPACT', regex: new RegExp('(?:^|[^A-Z0-9])([A-Z0-9]{2,12})(' + QUOTE_ASSETS + ')(?=$|[^A-Z0-9])', 'g') },
];

function unique(values) {
  return [...new Set(values.filter(Boolean))];
}

function collect(regex, text, map = (match) => match[1]) {
  const values = [];
  let match;
  regex.lastIndex = 0;
  while ((match = regex.exec(text)) !== null) {
    values.push(map(match));
    if (match[0].length === 0) regex.lastIndex += 1;
  }
  return values;
}

function parsePair(text) {
  const values = [];
  const rules = [];
  for (const pattern of PAIR_PATTERNS) {
    const matches = collect(pattern.regex, text, (match) => {
      const full = match[0].replace(/^[^A-Z0-9]+/, '').replace(/\s+/g, '').replace(/[\/-]/g, '');
      return full.toUpperCase();
    });
    if (matches.length) rules.push(pattern.id);
    values.push(...matches);
  }
  const pairs = unique(values);
  return { value: pairs.length === 1 ? pairs[0] : null, ambiguous: pairs.length > 1, rules };
}

function parseSide(text) {
  const sides = unique(collect(/\b(BUY|SELL)\b/g, text, (match) => match[1]));
  const unsupported = unique(collect(/\b(LONG|SHORT)\b/g, text, (match) => match[1]));
  return {
    value: sides.length === 1 && unsupported.length === 0 ? sides[0] : null,
    ambiguous: sides.length > 1 || (sides.length > 0 && unsupported.length > 0),
    unsupported: sides.length === 0 && unsupported.length > 0,
    rules: sides.map((side) => 'SIDE_' + side),
  };
}

function parseEntry(text) {
  const entryLabel = '\\b(?:ENTRY(?:\\s+PRICE)?|LIMIT(?:\\s+PRICE)?)\\s*(?:ZONE\\s*)?(?:@|:|=)?\\s*(?:USDT\\s*)?';
  const pairLabel = '\\b(?:BUY|SELL)\\s+(?:[A-Z0-9]{2,12}(?:\\s*[/\\-]\\s*)?(?:USDT|USDC|FDUSD|BTC|ETH|BNB))\\s*(?:@|AT)\\s*';
  const number = '([0-9]+(?:\\.[0-9]+)?)';
  const rangeTail = '\\s*(?:-|–|TO)\\s*([0-9]+(?:\\.[0-9]+)?)';
  const entryRange = collect(new RegExp(entryLabel + number + rangeTail, 'gi'), text);
  const pairRange = collect(new RegExp(pairLabel + number + rangeTail, 'gi'), text);
  const labelled = collect(new RegExp(entryLabel + number, 'gi'), text);
  const sideAt = collect(new RegExp(pairLabel + number, 'gi'), text);
  const values = unique([...labelled, ...sideAt]);
  const hasRange = entryRange.length > 0 || pairRange.length > 0;
  return {
    value: hasRange || values.length !== 1 ? null : values[0],
    ambiguous: hasRange || values.length > 1,
    range: hasRange,
    rules: [
      ...(labelled.length ? ['ENTRY_LABEL'] : []),
      ...(sideAt.length ? ['ENTRY_SIDE_AT'] : []),
      ...(hasRange ? ['ENTRY_RANGE'] : []),
    ],
  };
}

function parseStop(text) {
  const values = unique(collect(/\b(?:SL|STOP(?:\s+LOSS)?)\s*(?:@|:|=)?\s*([0-9]+(?:\.[0-9]+)?)/gi, text));
  return { value: values.length === 1 ? values[0] : null, ambiguous: values.length > 1, rules: values.length ? ['STOP_LOSS'] : [] };
}

function parseTargets(text) {
  const values = unique(collect(/\b(?:TP\s*\d*|TAKE\s*PROFIT\s*\d*|TARGET\s*\d*)\s*(?:@|:|=)?\s*([0-9]+(?:\.[0-9]+)?)/gi, text));
  return { values, rules: values.length ? ['TAKE_PROFIT'] : [] };
}

function parseTimeframe(text) {
  const values = unique(collect(/\b(\d+\s*(?:M|MIN|H|HR|D|DAY|W|WK))\b/gi, text, (match) => match[1].replace(/\s+/g, '').toLowerCase()));
  return { value: values.length === 1 ? values[0] : null, ambiguous: values.length > 1, rules: values.length ? ['TIMEFRAME'] : [] };
}

function parseLeverage(text) {
  const values = unique(collect(/\b(\d+(?:\.\d+)?)\s*[xX]\b/g, text));
  return { value: values.length === 1 ? values[0] : null, ambiguous: values.length > 1, rules: values.length ? ['STATED_LEVERAGE'] : [] };
}

export function normalizeTelegramExcerpt(value, maxLength = 280) {
  if (typeof value !== 'string') return '';
  return value
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLength);
}

export function parseTelegramSignal(messageText) {
  const text = typeof messageText === 'string' ? messageText.toUpperCase() : '';
  const pair = parsePair(text);
  const side = parseSide(text);
  const entry = parseEntry(text);
  const stop = parseStop(text);
  const targets = parseTargets(text);
  const timeframe = parseTimeframe(text);
  const leverage = parseLeverage(text);

  const reasons = [];
  if (pair.ambiguous) reasons.push('MULTIPLE_PAIRS');
  else if (!pair.value) reasons.push('PAIR_MISSING');
  if (side.ambiguous) reasons.push('CONFLICTING_DIRECTION');
  else if (side.unsupported) reasons.push('UNSUPPORTED_DIRECTION');
  else if (!side.value) reasons.push('SIDE_MISSING');
  if (entry.range) reasons.push('ENTRY_RANGE_NEEDS_REVIEW');
  else if (entry.ambiguous) reasons.push('MULTIPLE_ENTRY_VALUES');
  else if (!entry.value) reasons.push('ENTRY_MISSING');
  if (stop.ambiguous) reasons.push('MULTIPLE_STOP_VALUES');
  if (timeframe.ambiguous) reasons.push('MULTIPLE_TIMEFRAMES');
  if (leverage.ambiguous) reasons.push('MULTIPLE_LEVERAGE_VALUES');
  if (leverage.value && leverage.value !== '1') reasons.push('LEVERAGE_UNSUPPORTED');

  const ruleIds = unique([
    ...pair.rules, ...side.rules, ...entry.rules, ...stop.rules,
    ...targets.rules, ...timeframe.rules, ...leverage.rules,
  ]);

  return {
    parserVersion: TELEGRAM_PARSER_VERSION,
    symbol: pair.value,
    side: side.value,
    entryPrice: entry.value,
    stopPrice: stop.value,
    targets: targets.values,
    timeframe: timeframe.value,
    statedLeverage: leverage.value,
    ruleIds,
    status: reasons.length === 0 ? 'READY_FOR_ORDER_DRAFT' : 'NEEDS_REVIEW',
    reviewReason: reasons.length ? reasons.join('|') : null,
  };
}

export function parseTelegramContent({ text, sponsored = false } = {}) {
  const excerpt = normalizeTelegramExcerpt(text);
  if (sponsored) {
    return {
      excerpt, parserVersion: TELEGRAM_PARSER_VERSION,
      symbol: null, side: null, entryPrice: null, stopPrice: null,
      targets: [], timeframe: null, statedLeverage: null,
      ruleIds: ['SPONSORED_CONTENT_NOT_PARSED'],
      status: 'NEEDS_REVIEW', reviewReason: 'SPONSORED_CONTENT', isSponsored: true,
    };
  }
  return { excerpt, ...parseTelegramSignal(text), isSponsored: false };
}
