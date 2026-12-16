import { useCallback, useEffect, useState } from 'react';
import { errorMessage, formatEventTypeLabel, notificationsApi } from '@forge/sdk';
import type { NotificationPreference } from '@forge/sdk';
import { Spinner } from '../common/Spinner.tsx';
import { EmptyState } from '../ui/EmptyState.tsx';
import { ErrorState } from '../ui/ErrorState.tsx';
import { SettingsPanel } from './SettingsPanel.tsx';
import { logger } from '../../utils/logger.ts';

/**
 * Settings > Notifications (fix item 56): one switch per notification type the server knows,
 * the same preferences the phone app's notification settings edit. A change saves at once and
 * is undone on screen if the server refuses it.
 */
export function NotificationsTab() {
  const [prefs, setPrefs] = useState<NotificationPreference[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saving, setSaving] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoadError(null);
    setPrefs(null);
    try {
      const res = await notificationsApi.getPreferences();
      setPrefs(res.preferences);
    } catch (e) {
      logger.warn('api', 'Notification preferences fetch failed', e);
      setLoadError(errorMessage(e, 'Could not load your notification settings.'));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const toggle = async (eventType: string, enabled: boolean) => {
    if (!prefs) return;
    const before = prefs;
    const next = prefs.map((p) => (p.event_type === eventType ? { ...p, enabled } : p));
    setPrefs(next);
    setSaving(eventType);
    setSaveError(null);
    try {
      await notificationsApi.updatePreferences(next);
    } catch (e) {
      logger.warn('api', 'Notification preferences save failed', e);
      setPrefs(before);
      setSaveError(errorMessage(e, 'That change was not saved. Please try again.'));
    } finally {
      setSaving(null);
    }
  };

  return (
    <SettingsPanel title="Notifications" hint="Choose which notifications you get, here and on the phone app.">
      {loadError ? (
        <ErrorState
          title="Couldn't load your notification settings"
          description={loadError}
          onRetry={() => void load()}
        />
      ) : prefs === null ? (
        <Spinner />
      ) : prefs.length === 0 ? (
        <EmptyState
          title="No notification settings"
          description="They appear once the server defines notification types."
        />
      ) : (
        <ul className="divide-y divide-border-subtle" aria-label="Notification types">
          {prefs.map((p) => {
            const label = formatEventTypeLabel(p.event_type);
            return (
              <li key={p.event_type} className="flex items-center justify-between gap-4 py-3">
                <span className="text-sm text-text-primary">{label}</span>
                <button
                  type="button"
                  role="switch"
                  aria-checked={p.enabled}
                  aria-label={label}
                  disabled={saving !== null}
                  onClick={() => void toggle(p.event_type, !p.enabled)}
                  className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors
                              focus:outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:opacity-60
                              ${p.enabled ? 'bg-accent' : 'bg-surface-tertiary border border-border-default'}`}
                >
                  <span
                    aria-hidden
                    className={`inline-block h-4 w-4 rounded-full bg-white shadow transition-transform
                                ${p.enabled ? 'translate-x-6' : 'translate-x-1'}`}
                  />
                </button>
              </li>
            );
          })}
        </ul>
      )}
      {saveError && (
        <p role="alert" className="mt-3 text-sm text-error">
          {saveError}
        </p>
      )}
    </SettingsPanel>
  );
}
