import assert from 'node:assert/strict';
import test from 'node:test';
import { isTelegramConnectorConnected } from '../connector-status.js';

test('unlinked and unavailable Telegram states are not reported as connected', () => {
  for (const status of ['Ready to link', 'Unavailable', 'Unavailable on this deployment', 'Not connected', 'Not linked', 'Disconnected', '', null]) {
    assert.equal(isTelegramConnectorConnected(status), false, String(status));
  }
});

test('linked, connected and active Telegram states are reported as connected', () => {
  for (const status of ['Linked', 'Linked · @esvane_bot', 'Connected', '@esvane_bot connected', 'Active']) {
    assert.equal(isTelegramConnectorConnected(status), true, status);
  }
});