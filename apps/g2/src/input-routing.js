export function tradePreviewExpired(preview, now = Date.now()) {
  const expiry = Date.parse(preview?.expiresAt);
  return !Number.isFinite(expiry) || expiry <= now;
}

export function resolveTradeCaptureAction(containerName, tradeState = {}) {
  if (containerName === 'trade-access') {
    return tradeState.status === 'NEEDS_ACCESS' ? 'REQUEST_ACCESS' : null;
  }
  if (containerName === 'trade-confirm') {
    return tradeState.status === 'PREVIEW_READY' &&
      Boolean(tradeState.preview?.previewId && tradeState.preview?.confirmationToken)
      ? 'CONFIRM_ORDER'
      : null;
  }
  if (containerName === 'trade-cancel') {
    return tradeState.status === 'ORDER_RESULT' &&
      Boolean(tradeState.order?.orderId) &&
      ['NEW', 'PARTIALLY_FILLED', 'ACCEPTED'].includes(tradeState.order.status)
      ? 'CANCEL_ORDER'
      : null;
  }
  if (containerName === 'trade-action' &&
      ['NO_DRAFT', 'SUBMISSION_UNKNOWN', 'BLOCKED', 'INVALIDATED', 'ORDER_RESULT'].includes(tradeState.status)) {
    return 'RECONCILE';
  }
  return null;
}
