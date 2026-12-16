import { useCallback, useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { RefreshCw } from 'lucide-react';
import { ASSISTANT_SETTINGS_LIMITS, assistantApi, errorMessage, formatBudgetUsd } from '@forge/sdk';
import type {
  AssistantClaudeEffort,
  AssistantLlmSettings,
  AssistantLocalModels,
  AssistantModelChoice,
  AssistantSettingsView,
} from '@forge/sdk';
import { PageHeader } from '../../ui/PageHeader.tsx';
import { settingsPath } from '../settingsTabs.ts';
import { Spinner } from '../../common/Spinner.tsx';
import { SettingsSection } from '../../assistant/SettingsSection.tsx';
import { StorageMapSection } from '../../assistant/StorageMapSection.tsx';
import { LocalModelSelect } from '../../assistant/LocalModelSelect.tsx';
import { logger } from '../../../utils/logger.ts';

const L = ASSISTANT_SETTINGS_LIMITS;

const inputClass =
  'w-full rounded-md border border-border-default bg-surface-primary px-3 py-1.5 text-sm text-text-primary ' +
  'focus:outline-none focus:ring-2 focus:ring-accent disabled:opacity-60';

const Section = SettingsSection;

/** How often and how many times to ask again while the server is still listing local models. */
const LOCAL_POLL_MS = 800;
const LOCAL_POLL_TRIES = 15;

/**
 * The installed local models (fix list 24). The server answers at once from a cache and says
 * `pending` while it looks again, so this asks a few more times until the list is in.
 */
function useLocalModels(enabled: boolean) {
  const [list, setList] = useState<AssistantLocalModels | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const run = useRef(0);

  const load = useCallback(async (refresh: boolean) => {
    const id = ++run.current;
    setLoading(true);
    setError(null);
    try {
      let out = await assistantApi.localModels(refresh);
      for (let i = 0; out.pending && i < LOCAL_POLL_TRIES; i++) {
        if (run.current !== id) return;
        setList((prev) => (out.models.length > 0 || !prev ? out : prev));
        await new Promise((r) => setTimeout(r, LOCAL_POLL_MS));
        if (run.current !== id) return;
        out = await assistantApi.localModels();
      }
      if (run.current === id) setList(out);
    } catch (e) {
      logger.warn('api', 'Local model list fetch failed', e);
      if (run.current === id) setError(errorMessage(e, 'Could not list the local models.'));
    } finally {
      if (run.current === id) setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (enabled) void load(false);
    const runs = run; // a counter, not a DOM node: bumping it cancels the poll above
    return () => {
      runs.current++;
    };
  }, [enabled, load]);

  return { list, error, loading, refresh: () => void load(true) };
}

function localModelsStatus(list: AssistantLocalModels | null, loading: boolean): string {
  if (!list) return loading ? 'Looking for installed models…' : '';
  const n = list.models.length;
  const parts = [n === 1 ? '1 model' : `${n} models`];
  if (list.endpointReachable === true) parts.push('endpoint answering');
  const loaded = list.models.filter((m) => m.status === 'loaded').map((m) => m.id);
  if (loaded.length > 0) parts.push(`loaded: ${loaded.join(', ')}`);
  else if (list.endpointReachable === false) parts.push('endpoint not answering, showing the folder only');
  if (list.modelsDir) parts.push(list.folderError ? `${list.modelsDir} can't be read` : `folder ${list.modelsDir}`);
  if (loading || list.pending) parts.push('checking…');
  return parts.join(' · ');
}

function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <label className="flex flex-col gap-1 min-w-0">
      <span className="text-xs font-medium text-text-secondary">{label}</span>
      {children}
      {hint && <span className="text-[11px] text-text-muted">{hint}</span>}
    </label>
  );
}

function NumberField({
  label,
  hint,
  value,
  step,
  min,
  max,
  onChange,
}: {
  label: string;
  hint?: string;
  value: number;
  step?: number;
  min: number;
  max: number;
  onChange: (n: number) => void;
}) {
  return (
    <Field label={label} hint={hint ?? `${min} to ${max.toLocaleString()}`}>
      <input
        type="number"
        className={inputClass}
        value={Number.isFinite(value) ? value : ''}
        step={step ?? 1}
        min={min}
        max={max}
        onChange={(e) => onChange(e.target.value === '' ? Number.NaN : Number(e.target.value))}
      />
    </Field>
  );
}

/**
 * Provider + model for one route. Claude: a model from the price table, or "default" (the
 * Claude settings' model). Local: a model name sent to the local endpoint, or empty for the
 * local settings' model.
 */
function ModelPicker({
  label,
  choice,
  view,
  draft,
  allowInherit,
  inheritLabel,
  localModels,
  onChange,
}: {
  label: string;
  choice: AssistantModelChoice | null;
  view: AssistantSettingsView;
  draft: AssistantLlmSettings;
  allowInherit?: boolean;
  inheritLabel?: string;
  localModels: AssistantLocalModels['models'];
  onChange: (c: AssistantModelChoice | null) => void;
}) {
  const provider = choice?.provider ?? 'inherit';
  const claudeDefault = view.claudeModels.find((m) => m.id === draft.claude.model)?.label ?? draft.claude.model;
  return (
    <div className="flex flex-col sm:flex-row gap-2 min-w-0" role="group" aria-label={label}>
      <select
        aria-label={`${label} provider`}
        // Sized to its longest option, so "Automatic (Claude Haiku 5.5)" is never cut off (fix item 57).
        className={`${inputClass} sm:w-auto sm:min-w-36 sm:shrink-0`}
        value={provider}
        onChange={(e) => {
          const v = e.target.value;
          if (v === 'inherit') onChange(null);
          else onChange({ provider: v as AssistantModelChoice['provider'], model: '' });
        }}
      >
        {allowInherit && <option value="inherit">{inheritLabel ?? 'Default'}</option>}
        <option value="claude">Claude</option>
        <option value="local">Local</option>
      </select>
      {choice?.provider === 'claude' && (
        <select
          aria-label={`${label} model`}
          className={inputClass}
          value={choice.model}
          onChange={(e) => onChange({ provider: 'claude', model: e.target.value })}
        >
          <option value="">Claude default ({claudeDefault})</option>
          {view.claudeModels.map((m) => (
            <option key={m.id} value={m.id}>
              {m.label}
            </option>
          ))}
        </select>
      )}
      {choice?.provider === 'local' && (
        <LocalModelSelect
          label={`${label} model`}
          className={inputClass}
          value={choice.model}
          models={localModels}
          defaultLabel={`Local default (${draft.local.label || draft.local.model})`}
          onChange={(model) => onChange({ provider: 'local', model })}
        />
      )}
    </div>
  );
}

/**
 * LLM settings (admins): which model answers, routing by skill group ("route like MoE"),
 * per-group models, and the local and Claude model options. Saved on the server
 * (runtime_config), applied at once; server.conf holds the defaults. The API key is never
 * shown here, and the monthly budgets stay in server.conf. Settings > Admin > LLM settings since
 * fix item 57 (/assistant/settings redirects here).
 */
export function LlmSettingsSection() {
  const [view, setView] = useState<AssistantSettingsView | null>(null);
  const [draft, setDraft] = useState<AssistantLlmSettings | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const local = useLocalModels(view !== null);
  const localList = local.list?.models ?? [];

  useEffect(() => {
    let live = true;
    assistantApi
      .settings()
      .then((v) => {
        if (!live) return;
        setView(v);
        setDraft(v.settings);
      })
      .catch((e) => {
        logger.warn('api', 'Assistant settings fetch failed', e);
        if (live) setLoadError(errorMessage(e, 'Could not load the LLM settings.'));
      });
    return () => {
      live = false;
    };
  }, []);

  const update = useCallback((fn: (d: AssistantLlmSettings) => AssistantLlmSettings) => {
    setDraft((d) => (d ? fn(d) : d));
    setSaved(false);
  }, []);

  const dirty = !!view && !!draft && JSON.stringify(view.settings) !== JSON.stringify(draft);

  const save = async () => {
    if (!draft) return;
    const numbers = [
      draft.local.timeoutSeconds, draft.local.maxTokens, draft.local.temperature, draft.local.topP,
      draft.local.contextLength, draft.claude.maxTokens,
    ];
    if (!numbers.every(Number.isFinite)) {
      setSaveError('Fill in every number.');
      return;
    }
    setSaving(true);
    setSaveError(null);
    try {
      const urlChanged = view?.settings.local.url !== draft.local.url;
      const v = await assistantApi.updateSettings(draft);
      setView(v);
      if (urlChanged) local.refresh();
      setDraft(v.settings);
      setSaved(true);
    } catch (e) {
      logger.warn('api', 'Assistant settings save failed', e);
      setSaveError(errorMessage(e, 'Could not save the LLM settings.'));
    } finally {
      setSaving(false);
    }
  };

  const cancel = () => {
    if (!view) return;
    setDraft(view.settings);
    setSaveError(null);
    setSaved(false);
  };

  return (
    <div className="flex flex-col gap-4">
      <PageHeader
        level={2}
        title="LLM settings"
        purpose="Which model answers, routing by skill group, and the local and Claude model options. Saved on the server and used from the next request."
        actions={
          <Link
            to={settingsPath('usage')}
            className="px-3 py-1 rounded-full border border-border-default text-sm text-text-secondary
                       hover:bg-surface-tertiary hover:text-text-primary"
          >
            Assistant usage
          </Link>
        }
      />

      {loadError && (
        <p role="alert" className="text-sm text-error">
          {loadError}
        </p>
      )}
      {!view && !loadError && <Spinner />}

      {view && draft && (
        <>
          <Section
            title="Routing"
            hint="Route like MoE: a first, small request picks a skill group, then only that group's skills are sent. Adding skills then makes only their own group's requests longer."
          >
            <label className="flex items-center gap-2 text-sm text-text-primary">
              <input
                type="checkbox"
                checked={draft.routing}
                onChange={(e) => update((d) => ({ ...d, routing: e.target.checked }))}
              />
              Route by skill group (two model calls per request)
            </label>
            <Field label="Router model" hint="Picks the group. A small, fast model is enough.">
              <ModelPicker
                label="Router"
                choice={draft.router}
                view={view}
                draft={draft}
                localModels={localList}
                allowInherit
                inheritLabel={draft.defaultModel.provider === 'claude' ? 'Automatic (Claude Haiku 5.5)' : 'Same as default'}
                onChange={(c) => update((d) => ({ ...d, router: c }))}
              />
            </Field>
          </Section>

          <Section title="Default model" hint="Answers every group without its own model, and every request when routing is off.">
            <ModelPicker
              label="Default"
              choice={draft.defaultModel}
              view={view}
              draft={draft}
              localModels={localList}
              onChange={(c) => c && update((d) => ({ ...d, defaultModel: c }))}
            />
          </Section>

          <Section
            title="Per-group models"
            hint="Give a group its own model to learn what size each kind of task needs (compare in Usage, By task group). Local routes never write free-text answers. The graphics card holds one local model at a time, so routes that use different local models make it swap (a few seconds each)."
          >
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="text-xs text-text-muted">
                    <th scope="col" className="text-left font-medium py-1 pr-2">Group</th>
                    <th scope="col" className="text-left font-medium py-1 pr-2">What it covers</th>
                    <th scope="col" className="text-left font-medium py-1">Model</th>
                  </tr>
                </thead>
                <tbody>
                  {view.groups.map((g) => (
                    <tr key={g.name} className="border-t border-border-subtle align-top">
                      <td className="py-2 pr-2 font-medium text-text-primary">{g.name}</td>
                      <td className="py-2 pr-2 text-text-secondary">
                        <span className="block">{g.description}</span>
                        <span className="block text-[11px] text-text-muted">{g.skills.join(', ')}</span>
                      </td>
                      <td className="py-2 min-w-[16rem]">
                        <ModelPicker
                          label={`Group ${g.name}`}
                          choice={draft.groups[g.name] ?? null}
                          view={view}
                          draft={draft}
                          localModels={localList}
                          allowInherit
                          onChange={(c) =>
                            update((d) => {
                              const groups = { ...d.groups };
                              if (c) groups[g.name] = c;
                              else delete groups[g.name];
                              return { ...d, groups };
                            })
                          }
                        />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Section>

          <Section
            title="Local model"
            hint="An OpenAI-style server (llama-server, Ollama). Its real context size is set when llama-server starts (-c, split between --parallel slots); Forge only trims the oldest history turns to fit the length given here."
          >
            <div className="flex flex-wrap items-center gap-2 text-xs text-text-muted" data-testid="local-models-status">
              <span aria-live="polite">{localModelsStatus(local.list, local.loading)}</span>
              {local.error && (
                <span role="alert" className="text-error">
                  {local.error}
                </span>
              )}
              {view.settings.local.url !== draft.local.url && <span>Save to list the new endpoint's models.</span>}
              <button
                type="button"
                onClick={local.refresh}
                disabled={local.loading}
                className="flex items-center gap-1 px-2 py-0.5 rounded-full border border-border-default
                           text-text-secondary hover:bg-surface-tertiary hover:text-text-primary disabled:opacity-50"
              >
                <RefreshCw className="w-3 h-3" aria-hidden />
                Refresh list
              </button>
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Endpoint URL" hint="http:// or https://; empty = no local model">
                <input
                  className={inputClass}
                  value={draft.local.url}
                  onChange={(e) => update((d) => ({ ...d, local: { ...d.local, url: e.target.value.trim() } }))}
                />
              </Field>
              <Field label="Model" hint="Sent with each request: picks the model in llama-server router mode or Ollama">
                <LocalModelSelect
                  label="Local model"
                  className={inputClass}
                  value={draft.local.model}
                  models={localList}
                  // A label names one model: picking another clears it, so replies and usage
                  // don't show the old model's name (empty = "<model> (local)").
                  onChange={(model) =>
                    update((d) => ({
                      ...d,
                      local: { ...d.local, model, label: model === d.local.model ? d.local.label : '' },
                    }))
                  }
                />
              </Field>
              <Field label="Label" hint="Shown under replies; empty = model name + (local). Cleared when you pick another model.">
                <input
                  className={inputClass}
                  value={draft.local.label}
                  maxLength={60}
                  onChange={(e) => update((d) => ({ ...d, local: { ...d.local, label: e.target.value } }))}
                />
              </Field>
              <NumberField
                label="Timeout (seconds)"
                value={draft.local.timeoutSeconds}
                min={L.timeoutSeconds.min}
                max={L.timeoutSeconds.max}
                onChange={(n) => update((d) => ({ ...d, local: { ...d.local, timeoutSeconds: n } }))}
              />
              <NumberField
                label="Temperature"
                value={draft.local.temperature}
                step={0.05}
                min={L.temperature.min}
                max={L.temperature.max}
                onChange={(n) => update((d) => ({ ...d, local: { ...d.local, temperature: n } }))}
              />
              <NumberField
                label="Top-p"
                value={draft.local.topP}
                step={0.05}
                min={L.topP.min}
                max={L.topP.max}
                onChange={(n) => update((d) => ({ ...d, local: { ...d.local, topP: n } }))}
              />
              <NumberField
                label="Max tokens"
                value={draft.local.maxTokens}
                min={L.maxTokens.min}
                max={L.maxTokens.max}
                onChange={(n) => update((d) => ({ ...d, local: { ...d.local, maxTokens: n } }))}
              />
              <NumberField
                label="Context length (tokens)"
                value={draft.local.contextLength}
                min={L.contextLength.min}
                max={L.contextLength.max}
                onChange={(n) => update((d) => ({ ...d, local: { ...d.local, contextLength: n } }))}
              />
            </div>
            <Field label="System prompt" hint={`Put before Forge's own instructions. Up to ${L.systemPromptChars} characters.`}>
              <textarea
                className={`${inputClass} min-h-[4.5rem]`}
                value={draft.local.systemPrompt}
                maxLength={L.systemPromptChars}
                onChange={(e) => update((d) => ({ ...d, local: { ...d.local, systemPrompt: e.target.value } }))}
              />
            </Field>
            <Field label="Stop sequences" hint={`One per line, up to ${L.stops}, each up to ${L.stopChars} characters.`}>
              <textarea
                className={`${inputClass} min-h-[3.5rem] font-mono`}
                value={draft.local.stop.join('\n')}
                onChange={(e) =>
                  update((d) => ({
                    ...d,
                    local: { ...d.local, stop: e.target.value.split('\n').filter((s) => s.length > 0) },
                  }))
                }
              />
            </Field>
          </Section>

          <Section
            title="Claude"
            hint={
              view.claudeConfigured
                ? 'Only what applies to Claude: this API takes no temperature or top-p. The API key stays in the server environment.'
                : 'No Anthropic key is set on the server, so Claude routes fall back to the local model.'
            }
          >
            <div className="grid gap-3 sm:grid-cols-3">
              <Field label="Model">
                <select
                  className={inputClass}
                  value={draft.claude.model}
                  onChange={(e) => update((d) => ({ ...d, claude: { ...d.claude, model: e.target.value } }))}
                >
                  {view.claudeModels.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.label}
                    </option>
                  ))}
                </select>
              </Field>
              <NumberField
                label="Max tokens"
                hint="Thinking included"
                value={draft.claude.maxTokens}
                min={L.maxTokens.min}
                max={L.maxTokens.max}
                onChange={(n) => update((d) => ({ ...d, claude: { ...d.claude, maxTokens: n } }))}
              />
              <Field label="Effort" hint="Higher thinks more and costs more">
                <select
                  className={inputClass}
                  value={draft.claude.effort}
                  onChange={(e) =>
                    update((d) => ({ ...d, claude: { ...d.claude, effort: e.target.value as AssistantClaudeEffort } }))
                  }
                >
                  {view.efforts.map((e) => (
                    <option key={e} value={e}>
                      {e}
                    </option>
                  ))}
                </select>
              </Field>
            </div>
          </Section>

          <Section title="Monthly Claude budgets" hint="Set in server.conf; they cover every Claude call, router calls included.">
            <dl className="grid grid-cols-3 gap-3" data-testid="assistant-budgets">
              {[
                ['Each admin', view.budgets.adminUsd],
                ['Each other user', view.budgets.userUsd],
                ['Everyone together', view.budgets.totalUsd],
              ].map(([label, usd]) => (
                <div key={label as string}>
                  <dt className="text-xs text-text-muted">{label}</dt>
                  <dd className="text-base font-semibold text-text-primary tabular-nums">
                    {formatBudgetUsd(usd as number)}
                  </dd>
                </div>
              ))}
            </dl>
          </Section>

          <StorageMapSection />

          <div className="sticky bottom-0 -mx-4 sm:mx-0 px-4 py-3 bg-surface-primary border-t border-border-default flex flex-wrap items-center gap-3">
            <button
              type="button"
              onClick={() => void save()}
              disabled={!dirty || saving}
              className="px-4 py-2 rounded-md bg-accent text-on-accent text-sm font-medium disabled:opacity-50"
            >
              {saving ? 'Saving…' : 'Save'}
            </button>
            <button
              type="button"
              onClick={cancel}
              disabled={!dirty || saving}
              className="px-4 py-2 rounded-md border border-border-default text-sm text-text-secondary
                         hover:bg-surface-tertiary disabled:opacity-50"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={() => update(() => view.defaultsFromConfig)}
              disabled={saving}
              className="text-xs text-text-muted hover:text-text-primary hover:underline"
            >
              Use server.conf values
            </button>
            {saveError && (
              <p role="alert" className="text-sm text-error">
                {saveError}
              </p>
            )}
            {saved && !dirty && !saveError && (
              <p className="text-sm text-success" role="status">
                Saved. The next request uses these settings.
              </p>
            )}
          </div>
        </>
      )}
    </div>
  );
}
