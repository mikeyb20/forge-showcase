export type WidgetType =
  | 'weather'
  | 'rss_feed'
  | 'calendar'
  | 'system_stats'
  | 'recent_activity'
  | 'storage_usage'
  | 'now_playing'
  | 'quick_notes'
  | 'clock'
  | 'fx_rate'
  | 'todos'
  | 'focus_projects'
  | 'todays_brief'
  | 'assistant_usage';

export interface WidgetConfig {
  id?: number;
  widget_type: WidgetType;
  position_x: number;
  position_y: number;
  width: number;
  height: number;
  config: Record<string, unknown>;
}

export interface WeatherData {
  current: {
    temp: number;
    feels_like: number;
    humidity: number;
    conditions: string;
    icon: string;
    location?: string;
  };
  forecast: {
    date: string;
    temp_min: number;
    temp_max: number;
    conditions: string;
    icon: string;
  }[];
  cached: boolean;
  /** Past its cache time: the last good value while the server refreshes it (item 18).
   *  Older servers don't send it. */
  stale?: boolean;
}

/** GET /api/v1/dashboard/fx: Bank of Canada daily rate, `quote` per 1 `base`. */
export interface FxRate {
  series: string;
  base: string;
  quote: 'CAD';
  rate: number;
  /** YYYY-MM-DD the Bank published `rate` for. */
  date: string;
  previous_rate: number | null;
  previous_date: string | null;
  change: number | null;
  source: string;
  /** True when the Bank could not be reached and this is the last good value. */
  stale: boolean;
}

/** One series the batch could not load (the others are unaffected). */
export interface FxRateError {
  series: string;
  error: string;
}

/** GET /api/v1/dashboard/fx/batch: one entry per distinct series, in request order. */
export interface FxRatesResponse {
  rates: (FxRate | FxRateError)[];
}

export interface FocusProject {
  name: string;
  note: string;
  next_step: string;
  /** ISO time of the note, or '' when the project has none. */
  updated_at: string;
  status: string;
  maturity: string | null;
}

/** GET /api/v1/dashboard/focus-projects (automation owner only). */
export interface FocusProjectsResponse {
  projects: FocusProject[];
  truncated: boolean;
  fetched_at: string;
  stale: boolean;
}

export interface RSSFeed {
  id: number;
  title: string;
  url: string;
  items: {
    title: string;
    link: string;
    description: string;
    pub_date: string;
  }[];
}

export interface SystemStats {
  cpu_percent: number;
  memory_percent: number;
  memory_used_bytes: number;
  memory_total_bytes: number;
  disk_percent: number;
  disk_used_bytes: number;
  disk_total_bytes: number;
  active_connections: number;
  ws_connections: number;
  uptime_seconds: number;
  timestamp: string;
}

export interface StatsResponse extends SystemStats {
  history?: SystemStats[];
  /** ISO time of the last fully successful backup (scripts/backup.sh), or null
   *  when none is recorded. REST only: absent from history and stats:update. */
  last_backup_at?: string | null;
}

export interface WidgetRegistryEntry {
  type: WidgetType;
  label: string;
  description: string;
  icon: string;
  defaultWidth: number;
  defaultHeight: number;
  minWidth: number;
  minHeight: number;
  maxWidth: number;
  maxHeight: number;
  /** Offered to admins only (the widget's data is admin-only on the server). */
  adminOnly?: boolean;
}
