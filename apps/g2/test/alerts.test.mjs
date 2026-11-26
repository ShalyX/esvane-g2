import test from 'node:test';
import assert from 'node:assert/strict';
import { compareDecimal, evaluateForegroundAlerts } from '../src/alerts.js';

const above = { alertId: 'above-1', symbol: 'BTCUSDT', direction: 'ABOVE', targetPrice: '70000.00000000', enabled: true };
const below = { alertId: 'below-1', symbol: 'BTCUSDT', direction: 'BELOW', targetPrice: '60000.00', enabled: true };

function observe({ price, second, previousObservation = null, previousStates = new Map(), rules = [above], fixture = false, status = 'LIVE', ageMs = 500, asOf = null }) {
  return evaluateForegroundAlerts({
    symbol: 'BTCUSDT',
    price,
    quoteAsOf: asOf ?? new Date(Date.parse('2026-11-25T10:00:00.000Z') + second * 1000).toISOString(),
    quoteStatus: status,
    quoteAgeMs: ageMs,
    rules,
    previousObservation,
    previousStates,
    fixture,
  });
}

test('decimal comparison is exact and does not use binary floating point', () => {
  assert.equal(compareDecimal('50000.10000000', '50000.1'), 0);
  assert.equal(compareDecimal('0.00000010', '0.00000009'), 1);
  assert.equal(compareDecimal('999999999999999999.99', '1000000000000000000'), -1);
  assert.equal(compareDecimal('not-a-price', '1'), null);
});

test('ABOVE alert crosses once, deduplicates, then rearms only after price returns below', () => {
  const first = observe({ price: '69999.99', second: 0 });
  assert.deepEqual(first.triggeredAlertIds, []);
  const crossed = observe({ price: '70000.00', second: 5, previousObservation: first.previousObservation, previousStates: first.states });
  assert.deepEqual(crossed.triggeredAlertIds, ['above-1']);
  assert.equal(crossed.states.get('above-1').triggered, true);

  const duplicate = observe({ price: '70001', second: 5, previousObservation: crossed.previousObservation, previousStates: crossed.states });
  assert.deepEqual(duplicate.triggeredAlertIds, []);

  const rearmed = observe({ price: '69990', second: 10, previousObservation: duplicate.previousObservation, previousStates: duplicate.states });
  assert.equal(rearmed.states.get('above-1').armed, true);
  assert.equal(rearmed.states.get('above-1').triggered, false);

  const crossedAgain = observe({ price: '70010', second: 15, previousObservation: rearmed.previousObservation, previousStates: rearmed.states });
  assert.deepEqual(crossedAgain.triggeredAlertIds, ['above-1']);
});

test('BELOW alert triggers on a downward crossing', () => {
  const first = observe({ price: '60000.01', second: 0, rules: [below] });
  const crossed = observe({ price: '60000.00', second: 5, previousObservation: first.previousObservation, previousStates: first.states, rules: [below] });
  assert.deepEqual(crossed.triggeredAlertIds, ['below-1']);
});

test('a suspension/network gap over 15 seconds re-baselines without claiming a background crossing', () => {
  const first = observe({ price: '69999', second: 0 });
  const resumed = observe({ price: '70050', second: 20, previousObservation: first.previousObservation, previousStates: first.states });
  assert.deepEqual(resumed.triggeredAlertIds, []);
  assert.equal(resumed.states.get('above-1').armed, false);
  assert.equal(resumed.states.get('above-1').triggered, false);
});

test('stale quotes and synthetic fixtures never trigger alerts', () => {
  const first = observe({ price: '69999', second: 0 });
  const stale = observe({ price: '70050', second: 5, previousObservation: first.previousObservation, previousStates: first.states, status: 'STALE' });
  assert.deepEqual(stale.triggeredAlertIds, []);
  const fixture = observe({ price: '70050', second: 5, previousObservation: first.previousObservation, previousStates: first.states, fixture: true });
  assert.deepEqual(fixture.triggeredAlertIds, []);
  assert.equal(fixture.previousObservation, null);
});

test('invalid freshness metadata and timestamps cannot alter the last valid alert baseline', () => {
  const first = observe({ price: '69999', second: 0 });
  const invalidObservations = [
    observe({ price: '70050', second: 5, previousObservation: first.previousObservation, previousStates: first.states, ageMs: -1 }),
    observe({ price: '70050', second: 5, previousObservation: first.previousObservation, previousStates: first.states, ageMs: 5001 }),
    observe({ price: '70050', second: 5, previousObservation: first.previousObservation, previousStates: first.states, ageMs: Number.NaN }),
    observe({ price: '70050', second: 5, previousObservation: first.previousObservation, previousStates: first.states, asOf: 'not-a-timestamp' }),
  ];

  for (const result of invalidObservations) {
    assert.deepEqual(result.triggeredAlertIds, []);
    assert.equal(result.previousObservation, first.previousObservation);
    assert.equal(result.states, first.states);
  }

  const boundary = observe({
    price: '70050',
    second: 5,
    previousObservation: first.previousObservation,
    previousStates: first.states,
    ageMs: 5000,
  });
  assert.deepEqual(boundary.triggeredAlertIds, ['above-1']);
});

test('out-of-order provider observations are ignored without replacing the valid baseline', () => {
  const first = observe({ price: '69999', second: 10 });
  const delayed = observe({
    price: '70050',
    second: 5,
    previousObservation: first.previousObservation,
    previousStates: first.states,
  });
  assert.deepEqual(delayed.triggeredAlertIds, []);
  assert.equal(delayed.previousObservation, first.previousObservation);
  assert.equal(delayed.states, first.states);

  const current = observe({
    price: '70050',
    second: 15,
    previousObservation: delayed.previousObservation,
    previousStates: delayed.states,
  });
  assert.deepEqual(current.triggeredAlertIds, ['above-1']);
});

test('a gap at the 15-second boundary can compare; a longer gap must re-baseline', () => {
  const first = observe({ price: '69999', second: 0 });
  const atBoundary = observe({
    price: '70001',
    second: 15,
    previousObservation: first.previousObservation,
    previousStates: first.states,
  });
  assert.deepEqual(atBoundary.triggeredAlertIds, ['above-1']);

  const afterBoundary = observe({
    price: '70001',
    second: 15.001,
    previousObservation: first.previousObservation,
    previousStates: first.states,
  });
  assert.deepEqual(afterBoundary.triggeredAlertIds, []);
  assert.equal(afterBoundary.states.get('above-1').triggered, false);
});
