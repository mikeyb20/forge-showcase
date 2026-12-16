import { useCallback, useEffect, useState } from 'react';
import { formatDistanceToNow } from 'date-fns';
import { Filter } from 'lucide-react';
import { activityApi } from '@forge/sdk';
import { useWebSocket } from '../../hooks/useWebSocket.ts';
import { logger } from '../../utils/logger.ts';
import type { Activity } from '@forge/sdk';
import { describeActivityAction } from '../../utils/activityLabels.ts';

const FILTER_OPTIONS = [
  { value: '', label: 'All activity' },
  { value: 'file.upload', label: 'File uploads' },
  { value: 'message.sent', label: 'Messages' },
  { value: 'channel.created', label: 'Channels' },
  { value: 'project.created', label: 'Projects' },
  { value: 'user.signup', label: 'Sign ups' },
];

const MAX_ITEMS = 50;

interface ActivityWidgetProps {
  config?: Record<string, unknown>;
  onConfigChange?: (config: Record<string, unknown>) => void;
}

export function ActivityWidget({ config, onConfigChange }: ActivityWidgetProps) {
  const { subscribe } = useWebSocket();
  const [activities, setActivities] = useState<Activity[]>([]);
  const [filter, setFilter] = useState<string>(
    (config?.filter as string) ?? '',
  );
  const [loading, setLoading] = useState(true);

  // Fetch initial data
  useEffect(() => {
    activityApi
      .getGlobalActivity(undefined, filter || undefined)
      .then((data) => {
        setActivities(data.activities);
      })
      .catch((err) => logger.warn('dashboard', 'Failed to fetch activity', err))
      .finally(() => setLoading(false));
  }, [filter]);

  // WS subscription for real-time updates
  const handleNewActivity = useCallback(
    (data: Record<string, unknown>) => {
      const activity = data.activity as Activity;
      if (!activity) return;

      // Apply filter
      if (filter && activity.action !== filter) return;

      setActivities((prev) => {
        const next = [activity, ...prev];
        return next.length > MAX_ITEMS ? next.slice(0, MAX_ITEMS) : next;
      });
    },
    [filter],
  );

  useEffect(() => {
    const unsub = subscribe('activity:new', handleNewActivity);
    return unsub;
  }, [subscribe, handleNewActivity]);

  const handleFilterChange = (value: string) => {
    setLoading(true);
    setFilter(value);
    onConfigChange?.({ ...config, filter: value });
  };

  return (
    <div className="flex flex-col h-full">
      {/* Filter header */}
      <div className="flex items-center gap-2 pb-2 border-b border-border-default mb-2">
        <Filter className="w-3.5 h-3.5 text-text-muted" />
        <select
          value={filter}
          onChange={(e) => handleFilterChange(e.target.value)}
          className="text-xs bg-surface-secondary border border-border-default rounded px-1.5 py-0.5 text-text-primary"
        >
          {FILTER_OPTIONS.map((opt) => (
            <option key={opt.value} value={opt.value}>
              {opt.label}
            </option>
          ))}
        </select>
      </div>

      {/* Activity list */}
      <div className="flex-1 overflow-auto space-y-2">
        {loading ? (
          <div className="flex items-center justify-center h-full text-text-muted text-sm">
            Loading...
          </div>
        ) : activities.length === 0 ? (
          <div className="flex items-center justify-center h-full text-text-muted text-sm">
            No recent activity
          </div>
        ) : (
          activities.map((a) => (
            <div key={a.id} className="flex items-start gap-2 text-xs">
              {/* Avatar */}
              <div className="w-6 h-6 rounded-full bg-surface-tertiary flex items-center justify-center shrink-0 text-text-muted font-medium text-[10px]">
                {a.user?.username?.[0]?.toUpperCase() ?? '?'}
              </div>
              <div className="flex-1 min-w-0">
                <span className="font-medium text-text-primary">
                  {a.user?.display_name ?? a.user?.username ?? `User ${a.user_id}`}
                </span>{' '}
                <span className="text-text-secondary">
                  {describeActivityAction(a.action)}
                </span>
                <div className="text-text-muted">
                  {formatDistanceToNow(new Date(a.created_at), { addSuffix: true })}
                </div>
              </div>
            </div>
          ))
        )}
      </div>
    </div>
  );
}
