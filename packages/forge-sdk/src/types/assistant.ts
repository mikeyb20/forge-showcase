// Forge assistant (docs/assistant.md). Every reply is one skill's outcome.

export type AssistantStatus = 'done' | 'needs_confirmation' | 'failed';
export type AssistantTier = 'read' | 'create' | 'confirm';
/** Who wrote a reply: Claude through Anthropic's API, or the model on the Forge box. */
export type AssistantProvider = 'claude' | 'local';

export interface AssistantPage {
  key: string;
  /** In-app route, e.g. "/calendar". "/library/" is served outside the SPA. */
  path: string;
  label: string;
}

export interface AssistantTurn {
  role: 'user' | 'assistant';
  content: string;
}

export interface AssistantReply {
  status: AssistantStatus;
  skill: string;
  tier: AssistantTier;
  /** One short line for the user. */
  message: string;
  /** Skill result; `kind` says how to render it. Absent until a confirm-tier action runs. */
  data: AssistantData | null;
  /** Page the reply points at (navigate, explain, created items). */
  page: AssistantPage | null;
  confirmToken: string | null;
  expiresIn: number | null;
  /** Label of the model that wrote the reply, e.g. "Claude Opus 5.5" or "Qwen3-4B (local)". */
  model: string | null;
  provider: AssistantProvider | null;
  /** The preferred model was unavailable, so another one answered. */
  fellBack: boolean;
  /** Names the request's usage row, for thumbs up/down (`assistantApi.feedback`). */
  requestId?: string | null;
  /**
   * The user's saved thumbs on this reply (fix list 36). Only stored replies carry it (a
   * saved conversation reloaded); a fresh reply starts unrated.
   */
  rating?: AssistantRating;
}

/**
 * GET /api/v1/assistant/usage: the caller's own month of Claude spend against their budget,
 * and the model in use. Admins also get everyone's total and the ceiling.
 */
export interface AssistantUsage {
  /** "YYYY-MM", the Forge server's local month. */
  month: string;
  /** The caller's own Claude spend this month. */
  spentUsd: number;
  /** The caller's monthly budget (admin 150, everyone else 10 by default). */
  budgetUsd: number;
  /** Admins only: all users' spend this month; null for everyone else. */
  totalUsd: number | null;
  /** Admins only: the monthly ceiling for all users together; null for everyone else. */
  ceilingUsd: number | null;
  provider: AssistantProvider;
  /** Label of the preferred model. */
  model: string;
  claudeConfigured: boolean;
  /** Admins only: everyone's requests today (server-local day); null for everyone else. */
  requestsToday: number | null;
  /** Admins only: everyone's requests this month; null for everyone else. */
  requestsMonth: number | null;
}

export type AssistantUsageRange = '7d' | '30d' | '3m' | '12m';

/** GET /api/v1/assistant/usage/summary (admins): one bounded aggregate for a range. */
export interface AssistantUsageSummary {
  range: AssistantUsageRange;
  /** First and last day, "YYYY-MM-DD" in the server's time zone. */
  from: string;
  to: string;
  timezone: string;
  /** Every day of the range, oldest first. */
  days: { day: string; requests: number; costUsd: number; failures: number }[];
  totals: {
    requests: number;
    costUsd: number;
    failures: number;
    avgDurationMs: number;
    inputTokens: number;
    outputTokens: number;
  };
  byModel: { provider: AssistantProvider; model: string; requests: number; costUsd: number }[];
  bySkill: { skill: string; requests: number; costUsd: number }[];
  /** userId and username are null for deleted users and rolled-up rows. */
  byUser: { userId: number | null; username: string | null; requests: number; costUsd: number }[];
  /** Per routed skill group and model: what each kind of task costs and how it is rated. */
  byGroup: AssistantGroupUsage[];
}

/** One model call of an assistant turn (usage rows, migration 029). */
export type AssistantUsageStage = 'router' | 'pick';

export interface AssistantGroupUsage {
  /** Skill group ("music", "site"...); "" for requests from before groups were recorded,
   *  and for router lines. */
  group: string;
  /** Which model call: "router" (picks the group; one line per router model, requests =
   *  router calls, failures = answers naming no known group) or "pick" (picks the skill).
   *  Older servers send no stage: "pick". */
  stage: AssistantUsageStage;
  provider: AssistantProvider;
  model: string;
  requests: number;
  failures: number;
  avgDurationMs: number;
  costUsd: number;
  /** Thumbs up / thumbs down on replies. */
  good: number;
  bad: number;
}

/** A thumbs rating on one reply: 1 good, -1 bad, 0 cleared. */
export type AssistantRating = 1 | -1 | 0;

export type AssistantClaudeEffort = 'low' | 'medium' | 'high' | 'xhigh' | 'max';

/** Which model: `model` empty means the provider's own default (claude.model / local.model). */
export interface AssistantModelChoice {
  provider: AssistantProvider;
  model: string;
}

/** The local OpenAI-style model server (llama-server, Ollama). */
export interface AssistantLocalModelSettings {
  url: string;
  model: string;
  /** Shown under replies; empty means "<model> (local)". */
  label: string;
  timeoutSeconds: number;
  maxTokens: number;
  temperature: number;
  topP: number;
  /** Forge trims history to fit; the server's real context is set when it starts. */
  contextLength: number;
  systemPrompt: string;
  stop: string[];
}

export interface AssistantClaudeSettings {
  model: string;
  maxTokens: number;
  effort: AssistantClaudeEffort;
}

/** GET/PUT /api/v1/assistant/settings `settings` (admins). Never holds the API key. */
export interface AssistantLlmSettings {
  /** Route like MoE: one router call picks a skill group, then only its skills are sent. */
  routing: boolean;
  defaultModel: AssistantModelChoice;
  /** Null: the default model routes. */
  router: AssistantModelChoice | null;
  /** Per-group overrides; a group left out uses the default model. */
  groups: Record<string, AssistantModelChoice>;
  local: AssistantLocalModelSettings;
  claude: AssistantClaudeSettings;
}

export interface AssistantSkillGroup {
  name: string;
  description: string;
  skills: string[];
}

/** GET /api/v1/assistant/settings. */
export interface AssistantSettingsView {
  settings: AssistantLlmSettings;
  /** What server.conf says (used while nothing is saved). */
  defaultsFromConfig: AssistantLlmSettings;
  claudeModels: { id: string; label: string }[];
  efforts: AssistantClaudeEffort[];
  groups: AssistantSkillGroup[];
  /** An Anthropic key is set on the server. */
  claudeConfigured: boolean;
  /** Monthly Claude budgets from server.conf (read-only here). */
  budgets: { adminUsd: number; userUsd: number; totalUsd: number };
}

/** One installed local model (GET /api/v1/assistant/local-models). */
export interface AssistantLocalModel {
  /** The name to send: the endpoint's id when it serves the model, else the file name without .gguf. */
  id: string;
  /** "<name>.gguf" in the models folder; "" when it isn't there. */
  file: string;
  onDisk: boolean;
  /** Listed by the endpoint's GET /v1/models. */
  served: boolean;
  sizeBytes: number;
  /** llama-server router mode: "loaded", "loading", "unloaded", "sleeping"...; null otherwise. */
  status: string | null;
}

/** GET /api/v1/assistant/local-models (admins). */
export interface AssistantLocalModels {
  models: AssistantLocalModel[];
  /** The saved local endpoint ("" = none). */
  endpointUrl: string;
  /** Null when no endpoint is set. */
  endpointReachable: boolean | null;
  modelsDir: string;
  folderError: string | null;
  /** A refresh is running on the server: ask again shortly. */
  pending: boolean;
}

/**
 * Structured skill output. Known kinds: answer, navigate, explain, search, events, notes,
 * notifications, files, note_created, event_created, notifications_read, deleted, help.
 * Fields beyond `kind` stay in the server's snake_case shape.
 */
export interface AssistantData {
  kind: string;
  [key: string]: unknown;
}

export interface AssistantAskRequest {
  message: string;
  /** Ignored by the server when `conversationId` is set: the stored turns are the history. */
  history?: AssistantTurn[];
  /** A saved conversation: the turn and its reply are stored there. */
  conversationId?: number;
}

/** A saved chat on the /assistant page (GET /api/v1/assistant/conversations). */
export interface AssistantConversation {
  id: number;
  /** "" until the first message names it. */
  title: string;
  createdAt: string;
  /** The last message's time (renaming doesn't change it). */
  updatedAt: string;
  archived: boolean;
  /** The last message's text, at most 120 characters; "" for an empty chat. */
  preview: string;
}

/** One stored turn of a saved conversation. */
export interface AssistantStoredMessage {
  id: number;
  conversationId: number;
  role: 'user' | 'assistant';
  /** The user's words, or the reply's one-line message. */
  content: string;
  /**
   * Assistant turns: the reply as it was, for the same cards. Stored replies never carry a
   * confirm token, so a confirm card from before shows as expired. Null for user turns and
   * failed requests.
   */
  reply: AssistantReply | null;
  /** An assistant turn whose request failed (the model was down, the request was refused). */
  failed: boolean;
  requestId: string | null;
  /** The user's thumbs on an assistant turn: 1, -1, or 0 when not rated (fix list 36). */
  rating: AssistantRating;
  createdAt: string;
}

/** One page of a cursor-paged assistant list. */
export interface AssistantListPage<T> {
  items: T[];
  hasMore: boolean;
  /** Pass back as `cursor` for the next page; null on the last one. */
  nextCursor: string | null;
}

export interface AssistantConversationQuery {
  /** Title search (case-insensitive substring). */
  q?: string;
  archived?: boolean;
  cursor?: string | null;
  limit?: number;
}

/** One place on the server, as an admin wrote it down (the where_is skill's storage map). */
export interface AssistantStorageEntry {
  name: string;
  /** Absolute path; never read, only pointed at. */
  path: string;
  note: string;
  /** Members never see it. */
  adminOnly: boolean;
}

/** GET/PUT /api/v1/assistant/storage-map (admins). */
export interface AssistantStorageMap {
  entries: AssistantStorageEntry[];
  limits: { maxEntries: number; maxName: number; maxPath: number; maxNote: number };
  /** The folder picker has approved folders (server.conf storage_browse_roots). */
  browseEnabled?: boolean;
}

/** One folder in the storage map's folder picker. */
export interface AssistantFolder {
  name: string;
  /** Absolute path, ready for a storage map row. */
  path: string;
}

/**
 * GET /api/v1/assistant/storage-map/browse (admins). `path` '' is the list of approved
 * folders; `parent` '' goes back to that list, null when already there.
 */
export interface AssistantFolderPage {
  path: string;
  root: string;
  parent: string | null;
  folders: AssistantFolder[];
  nextCursor: string | null;
}

/** A slow drive is still opening: ask again after `pollAfterMs`. */
export interface AssistantFolderPending {
  pending: true;
  pollAfterMs: number;
}
