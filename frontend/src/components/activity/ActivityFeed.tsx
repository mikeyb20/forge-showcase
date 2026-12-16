import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  ACTIVITY_RANGES,
  ACTIVITY_RANGE_EMPTY_TEXT,
  DEFAULT_ACTIVITY_RANGE,
  activityApi,
  activityRangeFrom,
} from '@forge/sdk';
import { logger } from '../../utils/logger.ts';
import type { Activity, ActivityFeedResponse, ActivityRange } from '@forge/sdk';
import { Avatar } from '../ui/Avatar.tsx';
import { InfiniteScroll } from '../common/InfiniteScroll.tsx';
import { Spinner } from '../common/Spinner.tsx';
import { describeActivityAction } from '../../utils/activityLabels.ts';
import { formatDateTime, formatRelative } from '../../utils/formatDate.ts';

interface ActivityFeedProps {
  scope: 'user' | 'global';
  userId?: number;
}

function ActivityItem({ activity, showUser }: { activity: Activity; showUser: boolean }) {
  const displayName = activity.user
    ? activity.user.display_name || activity.user.username
    : undefined;

  return (
    <div className="flex items-start gap-3 py-3 border-b border-border-default last:border-b-0">
      {showUser && activity.user && (
        <Link to={`/u/${activity.user.username}`} className="shrink-0">
          <Avatar
            name={displayName || ''}
            avatarPath={activity.user.avatar_path}
            userId={activity.user.id}
            size="sm"
            decorative
          />
        </Link>
      )}
      <div className="min-w-0 flex-1">
        <p className="text-sm text-text-primary">
          {showUser && activity.user && (
            <Link
              to={`/u/${activity.user.username}`}
              className="font-medium text-accent hover:underline"
            >
              {displayName}
            </Link>
          )}{' '}
          {describeActivityAction(activity.action)}
        </p>
        <p className="text-xs text-text-muted mt-0.5">
          <time dateTime={activity.created_at} title={formatDateTime(activity.created_at)}>
            {formatRelative(activity.created_at)}
          </time>
        </p>
      </div>
    </div>
  );
}

const TYPE_OPTIONS = [
  { value: '', label: 'All types' },
  { value: 'user.login', label: 'Logins' },
  { value: 'user.signup', label: 'Signups' },
  { value: 'user.profile_update', label: 'Profile updates' },
  { value: 'user.password_change', label: 'Password changes' },
  { value: 'user.avatar_upload', label: 'Avatar uploads' },
];

export function ActivityFeed({ scope, userId }: ActivityFeedProps) {
  const [activities, setActivities] = useState<Activity[]>([]);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(true);
  const [cursor, setCursor] = useState<{ created_at: string; id: number } | undefined>();
  const [typeFilter, setTypeFilter] = useState('');
  const [range, setRange] = useState<ActivityRange>(DEFAULT_ACTIVITY_RANGE);
  const rangeFrom = useMemo(() => activityRangeFrom(range, new Date()), [range]);

  const fetchActivities = useCallback(async (
    cursorParam?: { created_at: string; id: number },
    append = false,
  ) => {
    setLoading(true);
    try {
      const cursorQuery = cursorParam
        ? { cursor_created_at: cursorParam.created_at, cursor_id: cursorParam.id }
        : undefined;

      // The lower bound is fixed when the range is picked (see rangeFrom) so pages stay consistent.
      const rangeQuery = rangeFrom ? { from: rangeFrom } : undefined;
      let data: ActivityFeedResponse;
      if (scope === 'user' && userId) {
        data = await activityApi.getUserActivity(userId, cursorQuery, typeFilter || undefined, rangeQuery);
      } else {
        data = await activityApi.getGlobalActivity(cursorQuery, typeFilter || undefined, rangeQuery);
      }

      setActivities(prev => append ? [...prev, ...data.activities] : data.activities);
      setHasMore(data.has_more);
      setCursor(data.next_cursor);
    } catch (e) {
      logger.warn('api', 'Failed to fetch activity', e);
    } finally {
      setLoading(false);
    }
  }, [scope, userId, typeFilter, rangeFrom]);

  useEffect(() => {
    setActivities([]);
    setCursor(undefined);
    fetchActivities();
  }, [fetchActivities]);

  const loadMore = useCallback(() => {
    if (cursor && !loading) {
      fetchActivities(cursor, true);
    }
  }, [cursor, loading, fetchActivities]);

  return (
    <div>
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <div role="group" aria-label="Date range" className="flex flex-wrap gap-1.5">
          {ACTIVITY_RANGES.map(opt => (
            <button
              key={opt.value}
              type="button"
              aria-pressed={range === opt.value}
              onClick={() => setRange(opt.value)}
              className={`px-3 py-1 rounded-full text-sm border transition-colors ${
                range === opt.value
                  ? 'bg-accent text-on-accent border-accent'
                  : 'bg-surface-secondary text-text-secondary border-border-default hover:text-text-primary'
              }`}
            >
              {opt.label}
            </button>
          ))}
        </div>
        <select
          aria-label="Activity type"
          value={typeFilter}
          onChange={(e) => setTypeFilter(e.target.value)}
          className="bg-surface-secondary border border-border-default rounded-md px-3 py-1.5
                     text-sm text-text-primary focus:outline-none focus:ring-1 focus:ring-accent"
        >
          {TYPE_OPTIONS.map(opt => (
            <option key={opt.value} value={opt.value}>{opt.label}</option>
          ))}
        </select>
      </div>

      <InfiniteScroll hasMore={hasMore} loading={loading} onLoadMore={loadMore}>
        {activities.length === 0 && !loading && (
          <p className="text-text-secondary text-sm py-4">
            {range === 'all' && !typeFilter ? 'No activity yet.' : ACTIVITY_RANGE_EMPTY_TEXT}
          </p>
        )}

        {activities.map(activity => (
          <ActivityItem
            key={activity.id}
            activity={activity}
            showUser={scope === 'global'}
          />
        ))}

        {loading && (
          <div className="flex justify-center py-4">
            <Spinner size="sm" />
          </div>
        )}
      </InfiniteScroll>
    </div>
  );
}
