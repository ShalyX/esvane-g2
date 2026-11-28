const NOT_CONNECTED = /^(?:not connected|not linked|disconnected|unavailable|ready to link)(?:\b|$)/i;
const CONNECTED_PREFIX = /^(?:linked|connected|active)(?:\b|$)/i;
const CONNECTED_SUFFIX = /\bconnected$/i;

export function isTelegramConnectorConnected(status) {
  if (typeof status !== 'string') return false;
  const normalized = status.trim();
  if (!normalized || NOT_CONNECTED.test(normalized)) return false;
  return CONNECTED_PREFIX.test(normalized) || CONNECTED_SUFFIX.test(normalized);
}