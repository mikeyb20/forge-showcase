import { getApiClient } from '../configure.ts';
import { retryWhilePending } from './pending.ts';
import type { Pending } from './pending.ts';
import type {
  WidgetConfig,
  WeatherData,
  RSSFeed,
  StatsResponse,
  FxRate,
  FxRatesResponse,
  FocusProjectsResponse,
} from '../types/dashboard.ts';

interface WidgetsResponse {
  widgets: WidgetConfig[];
}

interface SaveWidgetPayload {
  widget_type: string;
  position_x: number;
  position_y: number;
  width: number;
  height: number;
  config?: Record<string, unknown>;
}

interface FeedsResponse {
  feeds: RSSFeed[];
}

// Fix-list items 18 and 26-27: upstream data answers 202 `{"pending": true}` while the
// server's background worker fetches it; untilReady asks again (api/pending.ts).
export { PENDING_RETRIES as WIDGET_PENDING_RETRIES, pendingRetryTiming as widgetRetryTiming } from './pending.ts';

/** Feed fetches take up to 10 s on the server's worker (item 26). */
const RSS_ADD_RETRIES = 15;

function untilReady<T>(path: string): Promise<T> {
  return retryWhilePending(() => getApiClient().get<T | Pending>(path));
}

export const dashboardApi = {
  getWidgets(): Promise<WidgetsResponse> {
    return getApiClient().get('/api/v1/dashboard/widgets');
  },

  saveWidgets(widgets: WidgetConfig[]): Promise<WidgetsResponse> {
    const payload: SaveWidgetPayload[] = widgets.map((w) => ({
      widget_type: w.widget_type,
      position_x: w.position_x,
      position_y: w.position_y,
      width: w.width,
      height: w.height,
      config: w.config,
    }));
    return getApiClient().put('/api/v1/dashboard/widgets', { widgets: payload });
  },

  // Weather
  getWeather(location: string, units = 'metric'): Promise<WeatherData> {
    return untilReady(`/api/v1/dashboard/weather?location=${encodeURIComponent(location)}&units=${encodeURIComponent(units)}`);
  },

  // Exchange rate (Bank of Canada), e.g. series 'FXUSDCAD'
  getFxRate(series = 'FXUSDCAD'): Promise<FxRate> {
    return untilReady(`/api/v1/dashboard/fx?series=${encodeURIComponent(series)}`);
  },

  // Several series in one round trip (max 24; duplicates are dropped by the server)
  getFxRates(series: string[]): Promise<FxRatesResponse> {
    const list = series.map(encodeURIComponent).join(',');
    return untilReady(`/api/v1/dashboard/fx/batch?series=${list}`);
  },

  // Automation repo state (automation owner only; 403 for others, 503 when off).
  // To-dos moved to todosApi (/api/v1/todos); the old alias was removed in M-32.
  // Item 27: the first read after a server start answers pending while GitHub is asked.
  getFocusProjects(): Promise<FocusProjectsResponse> {
    return untilReady('/api/v1/dashboard/focus-projects');
  },

  // RSS. Reads never wait on a feed: they show the stored items, and a stale feed is
  // refreshed in the background for the next read (item 26).
  getRSSFeeds(): Promise<FeedsResponse> {
    return getApiClient().get('/api/v1/dashboard/rss');
  },

  /** Fetches the feed once to check it (on the server's worker), then subscribes. */
  addRSSFeed(url: string): Promise<RSSFeed> {
    return retryWhilePending(
      () => getApiClient().post<RSSFeed | Pending>('/api/v1/dashboard/rss', { url }),
      RSS_ADD_RETRIES,
    );
  },

  removeRSSFeed(feedId: number): Promise<void> {
    return getApiClient().del(`/api/v1/dashboard/rss/${feedId}`);
  },

  // Stats
  getStats(history = false): Promise<StatsResponse> {
    const qs = history ? '?history=true' : '';
    return getApiClient().get(`/api/v1/dashboard/stats${qs}`);
  },
};
