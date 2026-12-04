import type { NotificationTarget } from '@assistant/shared';
import type { SessionHub } from '../sessionHub';
import { createNotificationRecord } from '../../../plugins/core/notifications/server/service';

export async function publishReminderNotification(options: {
  reminderId: string;
  text: string;
  sessionHub?: SessionHub;
  target?: NotificationTarget;
  idempotencyKey?: string;
}): Promise<void> {
  const { reminderId, text, sessionHub, target, idempotencyKey } = options;
  const notification = {
    input: {
      kind: 'notification' as const,
      title: 'Reminder',
      body: text,
      sessionId: null,
      tts: true,
      voiceMode: 'speak' as const,
      ttsText: text,
      sourceEventId: reminderId,
      ...(target ? { target } : {}),
    },
    source: 'system' as const,
    ...(sessionHub ? { sessionHub } : {}),
  };
  if (idempotencyKey === undefined) {
    await createNotificationRecord(notification);
  } else {
    await createNotificationRecord({ ...notification, idempotencyKey });
  }
}
