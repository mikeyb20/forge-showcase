import { getApiClient } from '../configure.ts';
import { NetworkError } from '../errors.ts';
import type {
  AssistantAskRequest,
  AssistantClaudeEffort,
  AssistantConversation,
  AssistantConversationQuery,
  AssistantListPage,
  AssistantLocalModel,
  AssistantLocalModels,
  AssistantStoredMessage,
  AssistantData,
  AssistantGroupUsage,
  AssistantLlmSettings,
  AssistantModelChoice,
  AssistantRating,
  AssistantSettingsView,
  AssistantPage,
  AssistantProvider,
  AssistantReply,
  AssistantStatus,
  AssistantStorageEntry,
  AssistantStorageMap,
  AssistantFolder,
  AssistantFolderPage,
  AssistantFolderPending,
  AssistantTier,
  AssistantUsage,
  AssistantUsageRange,
  AssistantUsageSummary,
} from '../types/assistant.ts';

interface RawReply {
  status: string;
  skill: string;
  tier: string;
  message: string;
  data?: unknown;
  confirm_token?: string;
  expires_in?: number;
  model?: string;
  provider?: string;
  fell_back?: boolean;
  request_id?: string;
}

const STATUSES: readonly AssistantStatus[] = ['done', 'needs_confirmation', 'failed'];
const TIERS: readonly AssistantTier[] = ['read', 'create', 'confirm'];
const PROVIDERS: readonly AssistantProvider[] = ['claude', 'local'];
/** History the server keeps (AssistantService::MAX_HISTORY). */
export const ASSISTANT_HISTORY_LIMIT = 6;
/**
 * Give up waiting for the model after this long: Claude's timeout is 60 s with one retry,
 * then the local model as a fallback, plus queueing.
 */
export const ASSISTANT_WAIT_MS = 150_000;

const POLL_MIN_MS = 200;
const POLL_MAX_MS = 2_000;

function pollDelay(v: unknown, fallback: number): number {
  const ms = typeof v === 'number' && Number.isFinite(v) ? v : fallback;
  return Math.min(POLL_MAX_MS, Math.max(POLL_MIN_MS, ms));
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException('Aborted', 'AbortError'));
      return;
    }
    const t = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(t);
      reject(new DOMException('Aborted', 'AbortError'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function toPage(v: unknown): AssistantPage | null {
  if (!isRecord(v)) return null;
  const { key, path, label } = v;
  if (typeof key !== 'string' || typeof path !== 'string' || typeof label !== 'string') return null;
  // Only in-app paths; never let a reply send the user off-site.
  if (!path.startsWith('/') || path.startsWith('//')) return null;
  return { key, path, label };
}

/** Validate and map a server reply. Throws on a shape the client can't render. */
export function mapAssistantReply(raw: unknown): AssistantReply {
  if (!isRecord(raw)) throw new Error('Invalid assistant reply');
  const r = raw as Partial<RawReply>;
  if (
    !STATUSES.includes(r.status as AssistantStatus) ||
    !TIERS.includes(r.tier as AssistantTier) ||
    typeof r.skill !== 'string' ||
    typeof r.message !== 'string'
  ) {
    throw new Error('Invalid assistant reply');
  }
  const data =
    isRecord(r.data) && typeof r.data.kind === 'string' ? (r.data as AssistantData) : null;
  return {
    status: r.status as AssistantStatus,
    skill: r.skill,
    tier: r.tier as AssistantTier,
    message: r.message,
    data,
    page: data ? toPage(data.page) : null,
    confirmToken: typeof r.confirm_token === 'string' ? r.confirm_token : null,
    expiresIn: typeof r.expires_in === 'number' ? r.expires_in : null,
    model: typeof r.model === 'string' && r.model ? r.model : null,
    provider: PROVIDERS.includes(r.provider as AssistantProvider)
      ? (r.provider as AssistantProvider)
      : null,
    fellBack: r.fell_back === true,
    requestId: typeof r.request_id === 'string' && r.request_id ? r.request_id : null,
  };
}

/**
 * A confirm card that can no longer be confirmed: a stored reply (tokens are never saved) that
 * asked for confirmation, or whose to-do choices had tokens. Live replies always carry them.
 */
export function assistantReplyExpired(reply: AssistantReply): boolean {
  if (reply.status === 'needs_confirmation') return !reply.confirmToken;
  const d = reply.data;
  if (d?.kind !== 'choices' || d.action !== 'todo_done' || !Array.isArray(d.choices)) return false;
  return d.choices.length > 0 && d.choices.every((c) => !isRecord(c) || typeof c.confirm_token !== 'string');
}

function badConversation(): never {
  throw new Error('Invalid assistant conversation');
}

/** Validate and map one conversation from the server. Throws on a bad shape. */
export function mapAssistantConversation(raw: unknown): AssistantConversation {
  if (!isRecord(raw)) badConversation();
  const { id, title, created_at, updated_at, archived, preview } = raw;
  if (
    !finiteNumber(id) ||
    typeof title !== 'string' ||
    typeof created_at !== 'string' ||
    typeof updated_at !== 'string'
  ) {
    badConversation();
  }
  return {
    id,
    title,
    createdAt: created_at,
    updatedAt: updated_at,
    archived: archived === true,
    preview: typeof preview === 'string' ? preview : '',
  };
}

/**
 * Validate and map one stored message. A stored reply the client can't render (or a failed
 * request, stored as status "error") becomes `reply: null`; failed requests set `failed`.
 */
export function mapAssistantStoredMessage(raw: unknown): AssistantStoredMessage {
  if (!isRecord(raw)) badConversation();
  const { id, conversation_id, role, content, reply, request_id, rating, created_at } = raw;
  if (
    !finiteNumber(id) ||
    !finiteNumber(conversation_id) ||
    (role !== 'user' && role !== 'assistant') ||
    typeof content !== 'string' ||
    typeof created_at !== 'string'
  ) {
    badConversation();
  }
  const failed = role === 'assistant' && isRecord(reply) && reply.status === 'error';
  let mapped: AssistantReply | null = null;
  if (role === 'assistant' && isRecord(reply) && !failed) {
    try {
      mapped = mapAssistantReply(reply);
    } catch {
      mapped = null;
    }
  }
  const requestId = typeof request_id === 'string' && request_id ? request_id : null;
  // Fix list 36: the saved thumbs ride on the reply, so the same feedback buttons show them.
  const saved: AssistantRating = rating === 1 || rating === -1 ? rating : 0;
  if (mapped) mapped = { ...mapped, requestId: mapped.requestId ?? requestId, rating: saved };
  return {
    id,
    conversationId: conversation_id,
    role,
    content,
    reply: mapped,
    failed,
    requestId,
    rating: saved,
    createdAt: created_at,
  };
}

function mapListPage<T>(raw: unknown, map: (v: unknown) => T): AssistantListPage<T> {
  if (!isRecord(raw) || !Array.isArray(raw.items)) badConversation();
  return {
    items: raw.items.map(map),
    hasMore: raw.has_more === true,
    nextCursor: typeof raw.next_cursor === 'string' && raw.next_cursor ? raw.next_cursor : null,
  };
}

function finiteNumber(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v);
}

/** Validate and map GET /api/v1/assistant/usage. Throws on a shape the client can't show. */
export function mapAssistantUsage(raw: unknown): AssistantUsage {
  if (!isRecord(raw)) throw new Error('Invalid assistant usage');
  const {
    month, spent_usd, budget_usd, total_usd, ceiling_usd, provider, model, claude_configured,
    requests_today, requests_month,
  } = raw;
  if (
    typeof month !== 'string' ||
    !finiteNumber(spent_usd) ||
    !finiteNumber(budget_usd) ||
    (total_usd !== undefined && !finiteNumber(total_usd)) ||
    (ceiling_usd !== undefined && !finiteNumber(ceiling_usd)) ||
    (requests_today !== undefined && !finiteNumber(requests_today)) ||
    (requests_month !== undefined && !finiteNumber(requests_month)) ||
    !PROVIDERS.includes(provider as AssistantProvider) ||
    typeof model !== 'string' ||
    typeof claude_configured !== 'boolean'
  ) {
    throw new Error('Invalid assistant usage');
  }
  return {
    month,
    spentUsd: spent_usd,
    budgetUsd: budget_usd,
    totalUsd: finiteNumber(total_usd) ? total_usd : null,
    ceilingUsd: finiteNumber(ceiling_usd) ? ceiling_usd : null,
    provider: provider as AssistantProvider,
    model,
    claudeConfigured: claude_configured,
    requestsToday: finiteNumber(requests_today) ? requests_today : null,
    requestsMonth: finiteNumber(requests_month) ? requests_month : null,
  };
}

const RANGES: readonly AssistantUsageRange[] = ['7d', '30d', '3m', '12m'];

function badSummary(): never {
  throw new Error('Invalid assistant usage summary');
}

function num(v: unknown): number {
  return finiteNumber(v) ? v : badSummary();
}

function str(v: unknown): string {
  return typeof v === 'string' ? v : badSummary();
}

function list<T>(v: unknown, map: (e: Record<string, unknown>) => T): T[] {
  if (!Array.isArray(v)) badSummary();
  return v.map((e) => (isRecord(e) ? map(e) : badSummary()));
}

/** Validate and map GET /api/v1/assistant/usage/summary. Throws on a bad shape. */
export function mapAssistantUsageSummary(raw: unknown): AssistantUsageSummary {
  if (!isRecord(raw) || !isRecord(raw.totals) || !RANGES.includes(raw.range as AssistantUsageRange)) {
    badSummary();
  }
  const t = raw.totals;
  return {
    range: raw.range as AssistantUsageRange,
    from: str(raw.from),
    to: str(raw.to),
    timezone: str(raw.timezone),
    days: list(raw.days, (d) => ({
      day: str(d.day),
      requests: num(d.requests),
      costUsd: num(d.cost_usd),
      failures: num(d.failures),
    })),
    totals: {
      requests: num(t.requests),
      costUsd: num(t.cost_usd),
      failures: num(t.failures),
      avgDurationMs: num(t.avg_duration_ms),
      inputTokens: num(t.input_tokens),
      outputTokens: num(t.output_tokens),
    },
    byModel: list(raw.by_model, (m) => ({
      provider: PROVIDERS.includes(m.provider as AssistantProvider)
        ? (m.provider as AssistantProvider)
        : badSummary(),
      model: str(m.model),
      requests: num(m.requests),
      costUsd: num(m.cost_usd),
    })),
    bySkill: list(raw.by_skill, (k) => ({
      skill: str(k.skill),
      requests: num(k.requests),
      costUsd: num(k.cost_usd),
    })),
    byUser: list(raw.by_user, (u) => ({
      userId: u.user_id === null ? null : num(u.user_id),
      username: u.username === null ? null : str(u.username),
      requests: num(u.requests),
      costUsd: num(u.cost_usd),
    })),
    // Older servers don't send by_group.
    byGroup: raw.by_group === undefined ? [] : list(raw.by_group, mapGroupUsage),
  };
}

function mapGroupUsage(g: Record<string, unknown>): AssistantGroupUsage {
  return {
    group: str(g.group),
    stage: g.stage === 'router' ? 'router' : 'pick',
    provider: PROVIDERS.includes(g.provider as AssistantProvider)
      ? (g.provider as AssistantProvider)
      : badSummary(),
    model: str(g.model),
    requests: num(g.requests),
    failures: num(g.failures),
    avgDurationMs: num(g.avg_duration_ms),
    costUsd: num(g.cost_usd),
    good: num(g.good),
    bad: num(g.bad),
  };
}

// ─── LLM settings (admins) ───────────────────────────────────

export const ASSISTANT_CLAUDE_EFFORTS: readonly AssistantClaudeEffort[] = [
  'low', 'medium', 'high', 'xhigh', 'max',
];

/** The server's validation ranges (LlmSettings.h), for form hints and client-side checks. */
export const ASSISTANT_SETTINGS_LIMITS = {
  temperature: { min: 0, max: 2 },
  topP: { min: 0, max: 1 },
  maxTokens: { min: 16, max: 32000 },
  contextLength: { min: 512, max: 1_000_000 },
  timeoutSeconds: { min: 1, max: 300 },
  stops: 4,
  stopChars: 32,
  systemPromptChars: 2000,
} as const;

function badSettings(): never {
  throw new Error('Invalid assistant settings');
}

function sStr(v: unknown): string {
  return typeof v === 'string' ? v : badSettings();
}

function sNum(v: unknown): number {
  return finiteNumber(v) ? v : badSettings();
}

function rec(v: unknown): Record<string, unknown> {
  return isRecord(v) ? v : badSettings();
}

function mapChoice(v: unknown): AssistantModelChoice {
  const c = rec(v);
  if (!PROVIDERS.includes(c.provider as AssistantProvider)) badSettings();
  return { provider: c.provider as AssistantProvider, model: typeof c.model === 'string' ? c.model : '' };
}

function mapEffort(v: unknown): AssistantClaudeEffort {
  return ASSISTANT_CLAUDE_EFFORTS.includes(v as AssistantClaudeEffort)
    ? (v as AssistantClaudeEffort)
    : badSettings();
}

/** Validate and map one settings object (snake_case from the server). */
export function mapAssistantLlmSettings(raw: unknown): AssistantLlmSettings {
  const r = rec(raw);
  const local = rec(r.local);
  const claude = rec(r.claude);
  const groups: Record<string, AssistantModelChoice> = {};
  for (const [name, choice] of Object.entries(rec(r.groups ?? {}))) groups[name] = mapChoice(choice);
  if (typeof r.routing !== 'boolean') badSettings();
  if (!Array.isArray(local.stop)) badSettings();
  return {
    routing: r.routing,
    defaultModel: mapChoice(r.default),
    router: r.router === null || r.router === undefined ? null : mapChoice(r.router),
    groups,
    local: {
      url: sStr(local.url),
      model: sStr(local.model),
      label: sStr(local.label),
      timeoutSeconds: sNum(local.timeout_seconds),
      maxTokens: sNum(local.max_tokens),
      temperature: sNum(local.temperature),
      topP: sNum(local.top_p),
      contextLength: sNum(local.context_length),
      systemPrompt: sStr(local.system_prompt),
      stop: local.stop.map(sStr),
    },
    claude: {
      model: sStr(claude.model),
      maxTokens: sNum(claude.max_tokens),
      effort: mapEffort(claude.effort),
    },
  };
}

/** The settings in the server's shape, for PUT. */
export function assistantLlmSettingsToRaw(s: AssistantLlmSettings): Record<string, unknown> {
  const groups: Record<string, unknown> = {};
  for (const [name, c] of Object.entries(s.groups)) groups[name] = { provider: c.provider, model: c.model };
  return {
    routing: s.routing,
    default: { provider: s.defaultModel.provider, model: s.defaultModel.model },
    router: s.router ? { provider: s.router.provider, model: s.router.model } : null,
    groups,
    local: {
      url: s.local.url,
      model: s.local.model,
      label: s.local.label,
      timeout_seconds: s.local.timeoutSeconds,
      max_tokens: s.local.maxTokens,
      temperature: s.local.temperature,
      top_p: s.local.topP,
      context_length: s.local.contextLength,
      system_prompt: s.local.systemPrompt,
      stop: [...s.local.stop],
    },
    claude: { model: s.claude.model, max_tokens: s.claude.maxTokens, effort: s.claude.effort },
  };
}

/** Defaults the server enforces on the storage map (StorageMap.h). */
export const ASSISTANT_STORAGE_MAP_LIMITS = { maxEntries: 50, maxName: 60, maxPath: 200, maxNote: 200 } as const;

/** Map GET/PUT /api/v1/assistant/storage-map; rows without a name or path are dropped. */
export function mapAssistantStorageMap(raw: unknown): AssistantStorageMap {
  const loose = (v: unknown): Record<string, unknown> => (isRecord(v) ? v : {});
  const r = loose(raw);
  const limits = loose(r.limits);
  const lim = (v: unknown, d: number) => (typeof v === 'number' && Number.isInteger(v) && v > 0 ? v : d);
  const entries: AssistantStorageEntry[] = [];
  for (const item of Array.isArray(r.entries) ? r.entries : []) {
    const e = loose(item);
    if (typeof e.name !== 'string' || typeof e.path !== 'string' || !e.name || !e.path) continue;
    entries.push({
      name: e.name,
      path: e.path,
      note: typeof e.note === 'string' ? e.note : '',
      adminOnly: e.admin_only === true,
    });
  }
  return {
    entries,
    limits: {
      maxEntries: lim(limits.max_entries, ASSISTANT_STORAGE_MAP_LIMITS.maxEntries),
      maxName: lim(limits.max_name, ASSISTANT_STORAGE_MAP_LIMITS.maxName),
      maxPath: lim(limits.max_path, ASSISTANT_STORAGE_MAP_LIMITS.maxPath),
      maxNote: lim(limits.max_note, ASSISTANT_STORAGE_MAP_LIMITS.maxNote),
    },
    browseEnabled: r.browse_enabled === true,
  };
}

/** Map a folder picker reply: a page, or pending while a slow drive opens. */
export function mapAssistantFolderBrowse(raw: unknown): AssistantFolderPage | AssistantFolderPending {
  const r = isRecord(raw) ? raw : {};
  if (r.pending === true) {
    const ms = typeof r.poll_after_ms === 'number' && r.poll_after_ms > 0 ? r.poll_after_ms : 500;
    return { pending: true, pollAfterMs: ms };
  }
  const str = (v: unknown) => (typeof v === 'string' ? v : '');
  const folders: AssistantFolder[] = [];
  for (const item of Array.isArray(r.folders) ? r.folders : []) {
    if (!isRecord(item) || typeof item.name !== 'string' || typeof item.path !== 'string') continue;
    if (!item.name || !item.path.startsWith('/')) continue;
    folders.push({ name: item.name, path: item.path });
  }
  return {
    path: str(r.path),
    root: str(r.root),
    parent: typeof r.parent === 'string' ? r.parent : null,
    folders,
    nextCursor: typeof r.next_cursor === 'string' && r.next_cursor ? r.next_cursor : null,
  };
}

/** Validate and map GET/PUT /api/v1/assistant/settings. */
export function mapAssistantSettingsView(raw: unknown): AssistantSettingsView {
  const r = rec(raw);
  const budgets = rec(r.budgets);
  if (!Array.isArray(r.claude_models) || !Array.isArray(r.groups)) badSettings();
  return {
    settings: mapAssistantLlmSettings(r.settings),
    defaultsFromConfig: mapAssistantLlmSettings(r.defaults_from_config),
    claudeModels: r.claude_models.map((m) => {
      const o = rec(m);
      return { id: sStr(o.id), label: sStr(o.label) };
    }),
    efforts: Array.isArray(r.efforts) ? r.efforts.map(mapEffort) : [...ASSISTANT_CLAUDE_EFFORTS],
    groups: r.groups.map((g) => {
      const o = rec(g);
      if (!Array.isArray(o.skills)) badSettings();
      return { name: sStr(o.name), description: sStr(o.description), skills: o.skills.map(sStr) };
    }),
    claudeConfigured: r.claude_configured === true,
    budgets: {
      adminUsd: sNum(budgets.admin_usd),
      userUsd: sNum(budgets.user_usd),
      totalUsd: sNum(budgets.total_usd),
    },
  };
}

/** Validate and map GET /api/v1/assistant/local-models. Malformed model rows are skipped. */
export function mapAssistantLocalModels(raw: unknown): AssistantLocalModels {
  const r = rec(raw);
  if (!Array.isArray(r.models)) badSettings();
  const models: AssistantLocalModel[] = [];
  const seen = new Set<string>();
  for (const item of r.models) {
    if (!isRecord(item) || typeof item.id !== 'string' || !item.id || seen.has(item.id)) continue;
    seen.add(item.id);
    models.push({
      id: item.id,
      file: typeof item.file === 'string' ? item.file : '',
      onDisk: item.on_disk === true,
      served: item.served === true,
      sizeBytes: finiteNumber(item.size_bytes) && item.size_bytes > 0 ? item.size_bytes : 0,
      status: typeof item.status === 'string' && item.status ? item.status : null,
    });
  }
  return {
    models,
    endpointUrl: typeof r.endpoint_url === 'string' ? r.endpoint_url : '',
    endpointReachable: typeof r.endpoint_reachable === 'boolean' ? r.endpoint_reachable : null,
    modelsDir: typeof r.models_dir === 'string' ? r.models_dir : '',
    folderError: typeof r.folder_error === 'string' && r.folder_error ? r.folder_error : null,
    pending: r.pending === true,
  };
}

/** "4.7 GB" / "640 MB" for a model file; "" for 0. Decimal units, like the download pages. */
export function formatModelSize(bytes: number): string {
  if (!(bytes > 0)) return '';
  if (bytes >= 1e9) return `${(bytes / 1e9).toFixed(1)} GB`;
  if (bytes >= 1e6) return `${Math.round(bytes / 1e6)} MB`;
  return `${Math.max(1, Math.round(bytes / 1e3))} KB`;
}

/** The dropdown text for one local model: "Qwen3-8B · loaded · 5.0 GB", "tiny · on disk only". */
export function localModelOptionLabel(m: AssistantLocalModel): string {
  const parts = [m.id];
  if (m.status) parts.push(m.status);
  else if (!m.served) parts.push('on disk only');
  const size = formatModelSize(m.sizeBytes);
  if (size) parts.push(size);
  return parts.join(' · ');
}

/** The small muted line under an answer: which model wrote it. Null when the server didn't say. */
export function assistantModelLine(reply: AssistantReply): string | null {
  if (!reply.model) return null;
  return reply.fellBack ? `${reply.model} · fallback` : reply.model;
}

/** Spend to the cent: "$12.40". */
export function formatUsd(n: number): string {
  return `$${n.toFixed(2)}`;
}
const usd = formatUsd;

/** A budget: whole dollars without cents ("$10"), anything else to the cent ("$7.50"). */
export function formatBudgetUsd(n: number): string {
  return Number.isInteger(n) ? `$${n}` : usd(n);
}
const budget = formatBudgetUsd;

/**
 * The assistant footer line (AC-157): the caller's own spend against their budget, e.g.
 * "Claude Opus 5.5 · $1.20 of $10 this month". Admins also see everyone's total against the
 * ceiling: "... · everyone $30.00 of $200".
 */
export function assistantUsageLine(u: AssistantUsage): string {
  if (u.provider === 'local') return `${u.model || 'Local model'} · Claude off`;
  if (!u.claudeConfigured) return 'Claude not set up · the local model answers';
  const own = `${u.model} · ${usd(u.spentUsd)} of ${budget(u.budgetUsd)} this month`;
  if (u.totalUsd === null || u.ceilingUsd === null) return own;
  return `${own} · everyone ${usd(u.totalUsd)} of ${budget(u.ceilingUsd)}`;
}

/** "YYYY-MM-DDTHH:MM" in the device's local time. */
export function localMinute(d: Date = new Date()): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}

function deviceTimezone(): string | undefined {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || undefined;
  } catch {
    return undefined;
  }
}

export const assistantApi = {
  /**
   * Send one request and wait for the reply. The device's timezone and local time go along so
   * dates resolve. The server queues the turn (202 + job id) and the model answers in the
   * background, so this polls the job until it is done; `signal` stops waiting.
   */
  async ask(
    req: AssistantAskRequest,
    now: Date = new Date(),
    opts: {
      signal?: AbortSignal;
      /** With `conversationId`: the conversation once the turn is stored (its new title). */
      onConversation?: (conversation: AssistantConversation) => void;
    } = {},
  ): Promise<AssistantReply> {
    const body: Record<string, unknown> = { message: req.message, now_local: localMinute(now) };
    const tz = deviceTimezone();
    if (tz) body.timezone = tz;
    if (req.conversationId !== undefined) {
      // The server builds the history from the stored turns.
      body.conversation_id = req.conversationId;
    } else if (req.history?.length) {
      body.history = req.history.slice(-ASSISTANT_HISTORY_LIMIT);
    }

    const client = getApiClient();
    const sub = await client.post<unknown>('/api/v1/assistant', body);
    if (!isRecord(sub) || typeof sub.job_id !== 'string') {
      throw new Error('Invalid assistant reply');
    }
    if (sub.conversation !== undefined && opts.onConversation) {
      try {
        opts.onConversation(mapAssistantConversation(sub.conversation));
      } catch {
        // a bad conversation shape never stops the reply
      }
    }
    const path = `/api/v1/assistant/jobs/${encodeURIComponent(sub.job_id)}`;
    const deadline = Date.now() + ASSISTANT_WAIT_MS;
    let wait = pollDelay(sub.poll_after_ms, 500);
    for (;;) {
      await sleep(wait, opts.signal);
      const res = await client.get<unknown>(path);
      if (isRecord(res) && res.status === 'pending') {
        if (Date.now() >= deadline) throw new NetworkError('The assistant took too long to answer');
        wait = pollDelay(res.poll_after_ms, wait);
        continue;
      }
      return mapAssistantReply(res);
    }
  },

  /** The caller's own Claude spend this month against their budget (admins: plus the total). */
  async usage(): Promise<AssistantUsage> {
    return mapAssistantUsage(await getApiClient().get<unknown>('/api/v1/assistant/usage'));
  },

  /** Admins only (403 otherwise): usage per day and totals by model, skill and user. */
  async usageSummary(range: AssistantUsageRange = '30d'): Promise<AssistantUsageSummary> {
    return mapAssistantUsageSummary(
      await getApiClient().get<unknown>(
        `/api/v1/assistant/usage/summary?range=${encodeURIComponent(range)}`,
      ),
    );
  },

  /** Thumbs on one of the caller's own replies: 1 good, -1 bad, 0 clears. */
  async feedback(requestId: string, rating: AssistantRating): Promise<void> {
    await getApiClient().post<unknown>('/api/v1/assistant/feedback', {
      request_id: requestId,
      rating,
    });
  },

  /** Admins only: the LLM settings, server.conf defaults, models, groups and budgets. */
  async settings(): Promise<AssistantSettingsView> {
    return mapAssistantSettingsView(await getApiClient().get<unknown>('/api/v1/assistant/settings'));
  },

  /** Admins only: save the LLM settings (validated by the server, 400 names the bad field). */
  async updateSettings(settings: AssistantLlmSettings): Promise<AssistantSettingsView> {
    return mapAssistantSettingsView(
      await getApiClient().put<unknown>('/api/v1/assistant/settings', assistantLlmSettingsToRaw(settings)),
    );
  },

  /**
   * Admins only: installed local models (the endpoint's list merged with the models folder).
   * Answers at once from the server's cache; `pending` means ask again shortly.
   */
  async localModels(refresh = false): Promise<AssistantLocalModels> {
    return mapAssistantLocalModels(
      await getApiClient().get<unknown>(`/api/v1/assistant/local-models${refresh ? '?refresh=1' : ''}`),
    );
  },

  /** Admins only: the where_is storage map. */
  async storageMap(): Promise<AssistantStorageMap> {
    return mapAssistantStorageMap(await getApiClient().get<unknown>('/api/v1/assistant/storage-map'));
  },

  /**
   * Admins only: one page of folders under the approved roots (no path: the roots). May be
   * pending while a sleeping drive spins up; ask again after `pollAfterMs`.
   */
  async browseFolders(path = '', cursor = ''): Promise<AssistantFolderPage | AssistantFolderPending> {
    const q = new URLSearchParams();
    if (path) q.set('path', path);
    if (cursor) q.set('cursor', cursor);
    const qs = q.toString();
    return mapAssistantFolderBrowse(
      await getApiClient().get<unknown>(`/api/v1/assistant/storage-map/browse${qs ? `?${qs}` : ''}`),
    );
  },

  /** Admins only: replace the whole storage map (400 names the first bad entry). */
  async updateStorageMap(entries: readonly AssistantStorageEntry[]): Promise<AssistantStorageMap> {
    const body = {
      entries: entries.map((e) => ({ name: e.name, path: e.path, note: e.note, admin_only: e.adminOnly })),
    };
    return mapAssistantStorageMap(await getApiClient().put<unknown>('/api/v1/assistant/storage-map', body));
  },

  /**
   * Run a confirm-tier action the user approved. One-time; expires after `expiresIn` s. With
   * `conversationId` the outcome is stored in that conversation too.
   */
  async confirm(token: string, conversationId?: number): Promise<AssistantReply> {
    const body: Record<string, unknown> = { token };
    if (conversationId !== undefined) body.conversation_id = conversationId;
    return mapAssistantReply(await getApiClient().post<unknown>('/api/v1/assistant/confirm', body));
  },

  /** The caller's saved conversations, newest updated first (cursor paged). */
  async conversations(
    query: AssistantConversationQuery = {},
  ): Promise<AssistantListPage<AssistantConversation>> {
    const params = new URLSearchParams();
    if (query.q?.trim()) params.set('q', query.q.trim());
    if (query.archived) params.set('archived', 'true');
    if (query.cursor) params.set('cursor', query.cursor);
    if (query.limit) params.set('limit', String(query.limit));
    const qs = params.toString();
    return mapListPage(
      await getApiClient().get<unknown>(`/api/v1/assistant/conversations${qs ? `?${qs}` : ''}`),
      mapAssistantConversation,
    );
  },

  /** A new conversation; without a title the first message names it. */
  async createConversation(title?: string): Promise<AssistantConversation> {
    const body: Record<string, unknown> = {};
    if (title?.trim()) body.title = title.trim();
    return mapAssistantConversation(
      await getApiClient().post<unknown>('/api/v1/assistant/conversations', body),
    );
  },

  /** Rename (1 to 120 characters) and/or archive one of the caller's conversations. */
  async updateConversation(
    id: number,
    change: { title?: string; archived?: boolean },
  ): Promise<AssistantConversation> {
    const body: Record<string, unknown> = {};
    if (change.title !== undefined) body.title = change.title;
    if (change.archived !== undefined) body.archived = change.archived;
    return mapAssistantConversation(
      await getApiClient().patch<unknown>(`/api/v1/assistant/conversations/${id}`, body),
    );
  },

  /** Delete a conversation and all its messages. */
  async deleteConversation(id: number): Promise<void> {
    await getApiClient().del<unknown>(`/api/v1/assistant/conversations/${id}`);
  },

  /**
   * One page of a conversation's messages: the newest `limit` before `cursor`, oldest first
   * inside the page. `nextCursor` loads the earlier page.
   */
  async conversationMessages(
    id: number,
    opts: { cursor?: string | null; limit?: number } = {},
  ): Promise<AssistantListPage<AssistantStoredMessage>> {
    const params = new URLSearchParams();
    if (opts.cursor) params.set('cursor', opts.cursor);
    if (opts.limit) params.set('limit', String(opts.limit));
    const qs = params.toString();
    return mapListPage(
      await getApiClient().get<unknown>(
        `/api/v1/assistant/conversations/${id}/messages${qs ? `?${qs}` : ''}`,
      ),
      mapAssistantStoredMessage,
    );
  },
};
