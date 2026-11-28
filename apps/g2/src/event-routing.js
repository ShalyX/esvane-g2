import { EventSourceType, OsEventTypeList } from '@evenrealities/even_hub_sdk';
import { resolveTradeCaptureAction } from './input-routing.js';

const TRADE_CAPTURE_CONTAINERS = new Set([
  'trade-access',
  'trade-confirm',
  'trade-cancel',
  'trade-action',
]);

export function resolveEvenHubEvent(event, {
  activeScreen,
  isForeground = true,
  menuOverlayOpen = false,
  tradeState = {},
  lastNavigationInputAt = 0,
  now = Date.now(),
} = {}) {
  const sys = event?.sysEvent;
  const eventType = sys?.eventType ?? event?.textEvent?.eventType;

  if (eventType === OsEventTypeList.FOREGROUND_EXIT_EVENT) {
    return menuOverlayOpen
      ? { action: 'MENU_OVERLAY_CLOSE', menuOverlayOpen: false }
      : { action: 'FOREGROUND_EXIT', menuOverlayOpen: false };
  }

  if (eventType === OsEventTypeList.FOREGROUND_ENTER_EVENT) {
    return isForeground
      ? { action: 'MENU_OVERLAY_OPEN', menuOverlayOpen: true }
      : { action: 'FOREGROUND_ENTER', menuOverlayOpen: false };
  }

  if (eventType === OsEventTypeList.ABNORMAL_EXIT_EVENT ||
      eventType === OsEventTypeList.SYSTEM_EXIT_EVENT) {
    return { action: 'ABNORMAL_EXIT', menuOverlayOpen: false };
  }

  if (event?.menuItemClickEvent) {
    return {
      action: 'MENU_ITEM',
      itemID: event.menuItemClickEvent.itemID,
    };
  }

  if (eventType === OsEventTypeList.DOUBLE_CLICK_EVENT) {
    return { action: 'SHUTDOWN' };
  }

  if (eventType === OsEventTypeList.SCROLL_TOP_EVENT ||
      eventType === OsEventTypeList.SCROLL_BOTTOM_EVENT) {
    return { action: 'SCROLL', eventType };
  }

  // Simulator 0.9.5 can omit the zero-valued system click ordinal.
  // That fallback may navigate locally but never produces a trade action.
  const textClick = event?.textEvent?.eventType === OsEventTypeList.CLICK_EVENT;
  const implicitSystemClick = !event?.textEvent && sys?.eventType === undefined;
  const sysClick = Boolean(sys) &&
    (sys.eventType === OsEventTypeList.CLICK_EVENT || implicitSystemClick) &&
    [EventSourceType.TOUCH_EVENT_FROM_GLASSES_R, EventSourceType.TOUCH_EVENT_FROM_GLASSES_L]
      .includes(sys.eventSource);

  if (textClick && activeScreen === 'TRADE') {
    const containerName = event.textEvent?.containerName;
    if (!TRADE_CAPTURE_CONTAINERS.has(containerName)) {
      return { action: 'IGNORE' };
    }
    if (now - lastNavigationInputAt < 250) {
      return { action: 'IGNORE', reason: 'INPUT_DEBOUNCED' };
    }
    const tradeAction = resolveTradeCaptureAction(containerName, tradeState);
    return tradeAction
      ? { action: 'TRADE_CAPTURE', containerName, tradeAction }
      : { action: 'IGNORE', reason: 'TRADE_STATE_NOT_ACTIONABLE', containerName };
  }

  if (textClick || sysClick) {
    if (now - lastNavigationInputAt < 250) {
      return { action: 'IGNORE', reason: 'INPUT_DEBOUNCED' };
    }
    return { action: 'NAVIGATE_NEXT' };
  }

  return { action: 'IGNORE' };
}
