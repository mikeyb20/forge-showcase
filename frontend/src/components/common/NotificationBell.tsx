import { useCallback } from 'react';
import { useNavigate } from 'react-router-dom';
import { Bell, CheckCheck } from 'lucide-react';
import { useNotifications } from '../../hooks/useNotifications.ts';
import { useDropdown } from '../../hooks/useDropdown.ts';
import { Spinner } from './Spinner.tsx';
import { formatRelative } from '../../utils/formatDate.ts';

export function NotificationBell() {
  const {
    unreadCount,
    notifications,
    isLoading,
    hasMore,
    loadNotifications,
    loadMore,
    markRead,
    markAllRead,
  } = useNotifications();
  const { isOpen, toggle, close, ref } = useDropdown();
  const navigate = useNavigate();

  const handleToggle = useCallback(() => {
    if (!isOpen) {
      loadNotifications();
    }
    toggle();
  }, [isOpen, toggle, loadNotifications]);

  const handleClick = useCallback(
    (id: number, targetUrl: string, isRead: boolean) => {
      if (!isRead) markRead(id);
      close();
      if (targetUrl) navigate(targetUrl);
    },
    [markRead, close, navigate],
  );

  return (
    <div className="relative" ref={ref}>
      <button
        onClick={handleToggle}
        className="relative p-2 rounded-md text-text-secondary hover:bg-surface-tertiary
                   hover:text-text-primary transition-colors"
        aria-label="Notifications"
        aria-expanded={isOpen}
      >
        <Bell className="w-5 h-5" />
        {unreadCount > 0 && (
          <span
            className="absolute -top-0.5 -right-0.5 min-w-4 h-4 flex items-center justify-center
                       rounded-full bg-error text-white text-[10px] font-bold px-1"
          >
            {unreadCount > 99 ? '99+' : unreadCount}
          </span>
        )}
      </button>

      {isOpen && (
        <div
          className="absolute right-0 mt-1 w-80 max-h-96 bg-surface-elevated border border-border-default
                     rounded-lg shadow-lg z-50 flex flex-col overflow-hidden"
          role="menu"
        >
          {/* Header */}
          <div className="flex items-center justify-between px-3 py-2 border-b border-border-default">
            <h3 className="text-sm font-semibold text-text-primary">Notifications</h3>
            {unreadCount > 0 && (
              <button
                onClick={markAllRead}
                className="flex items-center gap-1 text-xs text-accent hover:text-accent-hover transition-colors"
              >
                <CheckCheck className="w-3.5 h-3.5" />
                Mark all read
              </button>
            )}
          </div>

          {/* List */}
          <div className="flex-1 overflow-y-auto">
            {isLoading && notifications.length === 0 ? (
              <div className="flex justify-center py-6">
                <Spinner size="sm" />
              </div>
            ) : notifications.length === 0 ? (
              <p className="text-sm text-text-muted text-center py-6">No notifications</p>
            ) : (
              <>
                {notifications.map((n) => (
                  <button
                    key={n.id}
                    onClick={() => handleClick(n.id, n.target_url, n.is_read)}
                    className={`w-full text-left px-3 py-2.5 border-b border-border-default last:border-0
                               hover:bg-surface-tertiary transition-colors
                               ${!n.is_read ? 'bg-accent/5' : ''}`}
                    role="menuitem"
                  >
                    <p className={`text-sm ${!n.is_read ? 'font-semibold text-text-primary' : 'text-text-secondary'}`}>
                      {n.title}
                    </p>
                    {n.body && (
                      <p className="text-xs text-text-muted mt-0.5 line-clamp-2">{n.body}</p>
                    )}
                    <p className="text-xs text-text-muted mt-1">{formatRelative(n.created_at)}</p>
                  </button>
                ))}
                {hasMore && (
                  <button
                    onClick={loadMore}
                    className="w-full text-center py-2 text-xs text-accent hover:text-accent-hover transition-colors"
                    disabled={isLoading}
                  >
                    {isLoading ? 'Loading...' : 'Load more'}
                  </button>
                )}
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
