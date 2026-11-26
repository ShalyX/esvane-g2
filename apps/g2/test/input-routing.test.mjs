import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveTradeCaptureAction } from '../src/input-routing.js';

test('only the exact captured preview region can confirm an order', () => {
  const ready = {
    status: 'PREVIEW_READY',
    preview: { previewId: 'preview-1', confirmationToken: 'one-time-token' },
  };
  assert.equal(resolveTradeCaptureAction('trade-confirm', ready), 'CONFIRM_ORDER');
  assert.equal(resolveTradeCaptureAction('header', ready), null);
  assert.equal(resolveTradeCaptureAction('trade-action', ready), null);
  assert.equal(resolveTradeCaptureAction('trade-confirm', { ...ready, status: 'ORDER_RESULT' }), null);
  assert.equal(resolveTradeCaptureAction('trade-confirm', {
    status: 'PREVIEW_READY', preview: { previewId: 'preview-1' },
  }), null);
});

test('trade access and cancellation captures are state-gated and separate from confirmation', () => {
  assert.equal(resolveTradeCaptureAction('trade-access', { status: 'NEEDS_ACCESS' }), 'REQUEST_ACCESS');
  assert.equal(resolveTradeCaptureAction('trade-access', { status: 'WAITING_APPROVAL' }), null);
  assert.equal(resolveTradeCaptureAction('trade-cancel', {
    status: 'ORDER_RESULT', order: { orderId: 'order-1', status: 'NEW' },
  }), 'CANCEL_ORDER');
  assert.equal(resolveTradeCaptureAction('trade-cancel', {
    status: 'ORDER_RESULT', order: { orderId: 'order-1', status: 'CANCELED' },
  }), null);
  assert.equal(resolveTradeCaptureAction('trade-action', { status: 'SUBMISSION_UNKNOWN' }), 'RECONCILE');
  assert.equal(resolveTradeCaptureAction('trade-confirm', { status: 'SUBMISSION_UNKNOWN' }), null);
});
