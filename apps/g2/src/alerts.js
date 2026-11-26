function decimalParts(value) {
  if (typeof value !== 'string' || !/^(?:0|[1-9]\d*)(?:\.\d+)?$/.test(value)) return null;
  const [whole, fraction = ''] = value.split('.');
  return { whole, fraction };
}

function scaledInteger(parts, scale) {
  return BigInt(parts.whole) * (10n ** BigInt(scale)) +
    BigInt(parts.fraction.padEnd(scale, '0') || '0');
}

export function compareDecimal(leftValue, rightValue) {
  const left = decimalParts(leftValue);
  const right = decimalParts(rightValue);
  if (!left || !right) return null;
  const scale = Math.max(left.fraction.length, right.fraction.length);
  const a = scaledInteger(left, scale);
  const b = scaledInteger(right, scale);
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * Evaluates only fresh foreground observations. The caller must stop polling when
 * the G2 app leaves the foreground. A >15s observation gap re-baselines instead
 * of manufacturing a crossing that may have happened while suspended.
 */
export function evaluateForegroundAlerts({
  symbol,
  price,
  quoteAsOf,
  quoteStatus,
  quoteAgeMs,
  rules,
  previousObservation,
  previousStates = new Map(),
  fixture = false,
}) {
  if (fixture) {
    return { previousObservation: null, states: new Map(), triggeredAlertIds: [] };
  }
  if (quoteStatus !== 'LIVE' || !Number.isFinite(quoteAgeMs) ||
      quoteAgeMs < 0 || quoteAgeMs > 5000 ||
      !decimalParts(price) || typeof quoteAsOf !== 'string') {
    return { previousObservation, states: previousStates, triggeredAlertIds: [] };
  }

  const observedAt = Date.parse(quoteAsOf);
  if (!Number.isFinite(observedAt)) {
    return { previousObservation, states: previousStates, triggeredAlertIds: [] };
  }
  if (previousObservation && previousObservation.symbol === symbol) {
    const previousObservedAt = Date.parse(previousObservation.asOf);
    if (quoteAsOf === previousObservation.asOf ||
        (Number.isFinite(previousObservedAt) && observedAt <= previousObservedAt)) {
      // Duplicate or out-of-order provider observations must not replace the last valid baseline.
      return { previousObservation, states: previousStates, triggeredAlertIds: [] };
    }
  }

  const sameSymbol = previousObservation?.symbol === symbol;
  const previousTime = sameSymbol ? Date.parse(previousObservation.asOf) : NaN;
  const gapMs = observedAt - previousTime;
  const canCompare = sameSymbol && Number.isFinite(previousTime) && gapMs > 0 && gapMs <= 15_000;
  const nextStates = new Map();
  const triggeredAlertIds = [];

  for (const rule of Array.isArray(rules) ? rules : []) {
    if (!rule || rule.enabled !== true || rule.symbol !== symbol ||
        !['ABOVE', 'BELOW'].includes(rule.direction) ||
        !decimalParts(rule.targetPrice) || typeof rule.alertId !== 'string') continue;

    const currentVsTarget = compareDecimal(price, rule.targetPrice);
    if (currentVsTarget === null) continue;
    const oldState = previousStates.get(rule.alertId);

    if (!canCompare || !oldState) {
      const armed = rule.direction === 'ABOVE'
        ? currentVsTarget < 0
        : currentVsTarget > 0;
      nextStates.set(rule.alertId, { armed, triggered: false });
      continue;
    }

    const previousVsTarget = compareDecimal(previousObservation.price, rule.targetPrice);
    if (previousVsTarget === null) {
      nextStates.set(rule.alertId, {
        armed: rule.direction === 'ABOVE' ? currentVsTarget < 0 : currentVsTarget > 0,
        triggered: false,
      });
      continue;
    }

    if (rule.direction === 'ABOVE') {
      if (oldState.armed && previousVsTarget < 0 && currentVsTarget >= 0) {
        nextStates.set(rule.alertId, { armed: false, triggered: true });
        triggeredAlertIds.push(rule.alertId);
      } else if (!oldState.armed && currentVsTarget < 0) {
        nextStates.set(rule.alertId, { armed: true, triggered: false });
      } else {
        nextStates.set(rule.alertId, oldState);
      }
    } else if (oldState.armed && previousVsTarget > 0 && currentVsTarget <= 0) {
      nextStates.set(rule.alertId, { armed: false, triggered: true });
      triggeredAlertIds.push(rule.alertId);
    } else if (!oldState.armed && currentVsTarget > 0) {
      nextStates.set(rule.alertId, { armed: true, triggered: false });
    } else {
      nextStates.set(rule.alertId, oldState);
    }
  }

  return {
    previousObservation: { symbol, price, asOf: quoteAsOf },
    states: nextStates,
    triggeredAlertIds,
  };
}
