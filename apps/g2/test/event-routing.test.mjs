import test from 'node:test';
import assert from 'node:assert/strict';
import {
  EventSourceType,
  OsEventTypeList,
  evenHubEventFromJson,
} from '@evenrealities/even_hub_sdk';
import { resolveEvenHubEvent } from '../src/event-routing.js';

const previewReady = {
  status: 'PREVIEW_READY',
  preview: { previewId: 'preview-1', confirmationToken: 'one-time-confirmation' },
};

function textClick(containerName, eventType = OsEventTypeList.CLICK_EVENT) {
  return evenHubEventFromJson({
    type: 'textEvent',
    jsonData: { containerID: 6, containerName, eventType },
  });
}

function systemEvent(eventType, eventSource) {
  return evenHubEventFromJson({
    type: 'sysEvent',
    jsonData: { eventType, eventSource },
  });
}

test('real SDK-parsed trade-confirm click routes only to one confirmation action', () => {
  const event = textClick('trade-confirm');
  assert.equal(event.textEvent.containerName, 'trade-confirm');
  assert.equal(event.textEvent.eventType, OsEventTypeList.CLICK_EVENT);

  assert.deepEqual(resolveEvenHubEvent(event, {
    activeScreen: 'TRADE',
    tradeState: previewReady,
    now: 1000,
    lastNavigationInputAt: 0,
  }), {
    action: 'TRADE_CAPTURE',
    containerName: 'trade-confirm',
    tradeAction: 'CONFIRM_ORDER',
  });
});

test('wrong regions, stale states and malformed confirmation data fail closed', () => {
  for (const name of ['header', 'trade-order', 'trade-parameters', 'trade-market', 'trade-balance', 'footer', 'unknown']) {
    assert.equal(resolveEvenHubEvent(textClick(name), {
      activeScreen: 'TRADE', tradeState: previewReady, now: 1000,
    }).action, 'IGNORE', name + ' must not navigate or confirm');
  }

  assert.equal(resolveEvenHubEvent(textClick('trade-confirm'), {
    activeScreen: 'TRADE',
    tradeState: { ...previewReady, status: 'ORDER_RESULT' },
    now: 1000,
  }).action, 'IGNORE');

  assert.equal(resolveEvenHubEvent(textClick('trade-confirm'), {
    activeScreen: 'TRADE',
    tradeState: { status: 'PREVIEW_READY', preview: { previewId: 'preview-1' } },
    now: 1000,
  }).action, 'IGNORE');

  assert.equal(resolveEvenHubEvent(textClick('trade-confirm', OsEventTypeList.SCROLL_BOTTOM_EVENT), {
    activeScreen: 'TRADE', tradeState: previewReady, now: 1000,
  }).action, 'SCROLL');
});

test('rapid duplicate taps are ignored by the G2 event router', () => {
  const decision = resolveEvenHubEvent(textClick('trade-confirm'), {
    activeScreen: 'TRADE',
    tradeState: previewReady,
    lastNavigationInputAt: 900,
    now: 1000,
  });
  assert.deepEqual(decision, { action: 'IGNORE', reason: 'INPUT_DEBOUNCED' });
});

test('a CANCEL_UNKNOWN order can only be reconciled, never blindly cancelled again', () => {
  const decision = resolveEvenHubEvent(textClick('trade-action'), {
    activeScreen: 'TRADE',
    tradeState: { status: 'SUBMISSION_UNKNOWN', order: { orderId: 'order-1', status: 'CANCEL_UNKNOWN' } },
    now: 1000,
  });
  assert.deepEqual(decision, {
    action: 'TRADE_CAPTURE',
    containerName: 'trade-action',
    tradeAction: 'RECONCILE',
  });
});

test('G2 touch clicks navigate; ring clicks and non-click events do not', () => {
  assert.equal(resolveEvenHubEvent(systemEvent(OsEventTypeList.CLICK_EVENT, EventSourceType.TOUCH_EVENT_FROM_GLASSES_R), {
    activeScreen: 'MARKET', now: 1000,
  }).action, 'NAVIGATE_NEXT');

  assert.equal(resolveEvenHubEvent(systemEvent(OsEventTypeList.CLICK_EVENT, EventSourceType.TOUCH_EVENT_FROM_GLASSES_L), {
    activeScreen: 'MARKET', now: 1000,
  }).action, 'NAVIGATE_NEXT');

  assert.equal(resolveEvenHubEvent(systemEvent(OsEventTypeList.CLICK_EVENT, EventSourceType.TOUCH_EVENT_FROM_RING), {
    activeScreen: 'MARKET', now: 1000,
  }).action, 'IGNORE');

  assert.equal(resolveEvenHubEvent(systemEvent(OsEventTypeList.LONG_PRESS_EVENT, EventSourceType.TOUCH_EVENT_FROM_GLASSES_R), {
    activeScreen: 'MARKET', now: 1000,
  }).action, 'IGNORE');
});

test('double tap remains the system exit gesture and is never an order confirmation', () => {
  assert.deepEqual(resolveEvenHubEvent(systemEvent(OsEventTypeList.DOUBLE_CLICK_EVENT, EventSourceType.TOUCH_EVENT_FROM_GLASSES_R), {
    activeScreen: 'TRADE',
    tradeState: previewReady,
    now: 1000,
  }), { action: 'SHUTDOWN' });
});

test('scrolling and menu selection are routed independently of trade confirmation', () => {
  assert.deepEqual(resolveEvenHubEvent(systemEvent(OsEventTypeList.SCROLL_BOTTOM_EVENT, EventSourceType.TOUCH_EVENT_FROM_GLASSES_R), {
    activeScreen: 'TRADE', now: 1000,
  }), { action: 'SCROLL', eventType: OsEventTypeList.SCROLL_BOTTOM_EVENT });

  assert.deepEqual(resolveEvenHubEvent({ menuItemClickEvent: { itemID: 4 } }, {
    activeScreen: 'TRADE', tradeState: previewReady, now: 1000,
  }), { action: 'MENU_ITEM', itemID: 4 });
});

test('menu overlay transitions do not pause the app; actual foreground transitions do', () => {
  assert.deepEqual(resolveEvenHubEvent(systemEvent(OsEventTypeList.FOREGROUND_ENTER_EVENT), {
    isForeground: true,
    menuOverlayOpen: false,
  }), { action: 'MENU_OVERLAY_OPEN', menuOverlayOpen: true });

  assert.deepEqual(resolveEvenHubEvent(systemEvent(OsEventTypeList.FOREGROUND_EXIT_EVENT), {
    isForeground: true,
    menuOverlayOpen: true,
  }), { action: 'MENU_OVERLAY_CLOSE', menuOverlayOpen: false });

  assert.deepEqual(resolveEvenHubEvent(systemEvent(OsEventTypeList.FOREGROUND_EXIT_EVENT), {
    isForeground: true,
    menuOverlayOpen: false,
  }), { action: 'FOREGROUND_EXIT', menuOverlayOpen: false });

  assert.deepEqual(resolveEvenHubEvent(systemEvent(OsEventTypeList.FOREGROUND_ENTER_EVENT), {
    isForeground: false,
    menuOverlayOpen: false,
  }), { action: 'FOREGROUND_ENTER', menuOverlayOpen: false });
});

test('abnormal and system exits always stop the foreground lifecycle', () => {
  for (const eventType of [OsEventTypeList.ABNORMAL_EXIT_EVENT, OsEventTypeList.SYSTEM_EXIT_EVENT]) {
    assert.deepEqual(resolveEvenHubEvent(systemEvent(eventType), {
      isForeground: true,
      menuOverlayOpen: true,
    }), { action: 'ABNORMAL_EXIT', menuOverlayOpen: false });
  }
});

test('only a bare glasses system event can navigate with an omitted click ordinal', () => {
  const missingType = evenHubEventFromJson({
    type: 'textEvent',
    jsonData: { containerID: 6, containerName: 'trade-confirm' },
  });
  assert.equal(missingType.textEvent.containerName, 'trade-confirm');
  assert.equal(missingType.textEvent.eventType, undefined);
  assert.deepEqual(resolveEvenHubEvent(missingType, {
    activeScreen: 'TRADE', tradeState: previewReady, now: 1000,
  }), { action: 'IGNORE' });

  const malformedType = evenHubEventFromJson({
    type: 'textEvent',
    jsonData: { containerID: 6, containerName: 'trade-confirm', eventType: 99 },
  });
  assert.deepEqual(resolveEvenHubEvent(malformedType, {
    activeScreen: 'TRADE', tradeState: previewReady, now: 1000,
  }), { action: 'IGNORE' });

  const missingSystemType = evenHubEventFromJson({
    type: 'sysEvent',
    jsonData: { eventSource: EventSourceType.TOUCH_EVENT_FROM_GLASSES_R },
  });
  assert.deepEqual(resolveEvenHubEvent(missingSystemType, {
    activeScreen: 'MARKET', now: 1000,
  }), { action: 'NAVIGATE_NEXT' });
  assert.deepEqual(resolveEvenHubEvent(missingSystemType, {
    activeScreen: 'TRADE', tradeState: previewReady, now: 1000,
  }), { action: 'NAVIGATE_NEXT' });
  assert.equal(resolveEvenHubEvent(systemEvent(undefined, EventSourceType.TOUCH_EVENT_FROM_RING), {
    activeScreen: 'TRADE', tradeState: previewReady, now: 1000,
  }).action, 'IGNORE');
  assert.equal(resolveEvenHubEvent({
    ...missingType,
    sysEvent: { eventType: OsEventTypeList.CLICK_EVENT },
  }, { activeScreen: 'TRADE', tradeState: previewReady, now: 1000 }).action, 'IGNORE');
});
