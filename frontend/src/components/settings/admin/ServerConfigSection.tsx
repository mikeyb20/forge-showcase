import { useCallback, useEffect, useState } from 'react';
import { adminConfigApi, errorMessage, isEditableConfigKey } from '@forge/sdk';
import { Button } from '../../ui/Button.tsx';
import { PageHeader } from '../../ui/PageHeader.tsx';
import { Spinner } from '../../common/Spinner.tsx';
import { logger } from '../../../utils/logger.ts';
import { TodoScriptReviewCard } from './TodoScriptReviewCard.tsx';

/**
 * Audit S-08: only allow-listed keys are editable here; the rest is state the server keeps,
 * changed on its feature's own page (todo_sync_* on the card above, audit S-01).
 */
const isReadOnlyKey = (key: string) => !isEditableConfigKey(key);

function useAdminConfig() {
  const [config, setConfig] = useState<Record<string, string>>({});
  const [draft, setDraft] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [savedAt, setSavedAt] = useState<number | null>(null);

  const refresh = useCallback(async () => {
    setError(null);
    try {
      const result = await adminConfigApi.get();
      setConfig(result.config);
      setDraft(result.config);
    } catch (e) {
      logger.warn('api', 'Failed to load config', e);
      setError(errorMessage(e, 'Failed to load config'));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const setField = useCallback((key: string, value: string) => {
    setDraft((prev) => ({ ...prev, [key]: value }));
  }, []);

  // Only send editable keys whose value changed.
  const changed = Object.keys(draft).filter((k) => isEditableConfigKey(k) && draft[k] !== config[k]);

  const save = useCallback(async () => {
    if (changed.length === 0) return;
    if (!window.confirm('Apply configuration changes?')) return;
    setSaving(true);
    setError(null);
    try {
      const patch: Record<string, string> = {};
      for (const k of changed) patch[k] = draft[k];
      const result = await adminConfigApi.update(patch);
      setConfig(result.config);
      setDraft(result.config);
      setSavedAt(Date.now());
    } catch (e) {
      logger.warn('api', 'Failed to save config', e);
      setError(errorMessage(e, 'Failed to save config'));
    } finally {
      setSaving(false);
    }
  }, [changed, draft]);

  return {
    draft,
    loading,
    saving,
    error,
    savedAt,
    dirty: changed.length > 0,
    setField,
    save,
  };
}

/**
 * Settings > Admin > Server config (was /admin/config, fix items 56-57): the runtime config keys
 * the server lets an admin change. Save enables once something changed.
 */
export function ServerConfigSection() {
  const { draft, loading, saving, error, savedAt, dirty, setField, save } = useAdminConfig();
  const keys = Object.keys(draft).sort();

  return (
    <div className="max-w-3xl">
      <PageHeader
        level={2}
        title="Server config"
        purpose="Values the server keeps at runtime. Greyed-out ones are changed on their own page and are shown here read-only."
        actions={
          <Button className="text-sm" onClick={() => void save()} disabled={!dirty || saving}>
            {saving ? 'Saving…' : 'Save changes'}
          </Button>
        }
      />
      <TodoScriptReviewCard />
      {error && (
        <div role="alert" className="mb-4 p-3 rounded-md border border-error/40 bg-error/10 text-error text-sm">
          {error}
        </div>
      )}
      {savedAt != null && !dirty && !error && (
        <div className="mb-4 p-3 rounded-md border border-success/40 bg-success/10 text-success text-sm">
          Configuration saved.
        </div>
      )}
      {loading ? (
        <Spinner />
      ) : keys.length === 0 ? (
        <div className="text-text-secondary text-sm py-8 text-center">
          No runtime configuration keys are set.
        </div>
      ) : (
        <div className="space-y-3">
          {keys.map((key) => (
            <label key={key} className="flex flex-col gap-1">
              <span className="font-mono text-sm text-text-secondary">{key}</span>
              <input
                type="text"
                value={draft[key]}
                readOnly={isReadOnlyKey(key)}
                title={isReadOnlyKey(key) ? 'Kept by the server; changed on its own page' : undefined}
                onChange={(e) => setField(key, e.target.value)}
                className="w-full rounded-md border border-border-default bg-surface-secondary px-3 py-2 text-sm text-text-primary focus:outline-none focus:ring-2 focus:ring-accent read-only:opacity-60"
              />
            </label>
          ))}
        </div>
      )}
    </div>
  );
}
