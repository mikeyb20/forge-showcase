import { useEffect, useState } from 'react';
import * as Notifications from 'expo-notifications';
import { notificationsApi } from '@forge/sdk';
import { foregroundStore, type PushedNotification } from '../state/foregroundStore.ts';
import { resolveNotificationDeeplink } from '../state/deeplink.ts';
import { navigateToTarget } from '../navigation/navigationRef.ts';

let handlersInstalled = false;
let receivedSub: Notifications.EventSubscription | null = null;
let responseSub: Notifications.EventSubscription | null = null;

function extractPayload(req: Notifications.NotificationRequest): PushedNotification {
  const data = (req.content.data ?? {}) as Record<string, unknown>;
  const targetUrl = typeof data.target_url === 'string' ? data.target_url : undefined;
  const rawId = data.notificationId;
  const notificationId =
    typeof rawId === 'number' && Number.isInteger(rawId) && rawId > 0 ? rawId : undefined;
  const result: PushedNotification = {
    title: req.content.title ?? '',
    body: req.content.body ?? '',
  };
  if (targetUrl !== undefined) result.targetUrl = targetUrl;
  if (notificationId !== undefined) result.notificationId = notificationId;
  return result;
}

function handleResponse(response: Notifications.NotificationResponse): void {
  const payload = extractPayload(response.notification.request);
  if (payload.notificationId !== undefined) {
    notificationsApi.markRead(payload.notificationId).catch(() => {
      // server-side mark-read failure is non-fatal
    });
  }
  const target = resolveNotificationDeeplink(payload.targetUrl);
  if (!target) return;
  if (navigateToTarget(target)) return;
  // Cold launch: nav tree not yet mounted — retry up to 30 × 100ms.
  let attempts = 0;
  const interval = setInterval(() => {
    attempts += 1;
    if (navigateToTarget(target) || attempts >= 30) clearInterval(interval);
  }, 100);
}

export function setupPushHandlers(): void {
  if (handlersInstalled) return;
  handlersInstalled = true;

  Notifications.setNotificationHandler({
    handleNotification: async () => ({
      shouldShowBanner: true,
      shouldShowList: true,
      shouldPlaySound: false,
      shouldSetBadge: false,
    }),
  });

  receivedSub = Notifications.addNotificationReceivedListener((n) => {
    foregroundStore.set(extractPayload(n.request));
  });

  responseSub = Notifications.addNotificationResponseReceivedListener(handleResponse);

  // Cold launch from a notification tap
  Notifications.getLastNotificationResponseAsync()
    .then((resp) => {
      if (resp) handleResponse(resp);
    })
    .catch(() => {
      // ignore — best-effort
    });
}

export function teardownPushHandlers(): void {
  receivedSub?.remove();
  responseSub?.remove();
  receivedSub = null;
  responseSub = null;
  handlersInstalled = false;
}

export function useForegroundNotification(): {
  current: PushedNotification | null;
  dismiss: () => void;
} {
  const [current, setCurrent] = useState<PushedNotification | null>(foregroundStore.get());
  useEffect(() => foregroundStore.subscribe(setCurrent), []);
  return {
    current,
    dismiss: () => foregroundStore.set(null),
  };
}
