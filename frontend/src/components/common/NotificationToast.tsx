import { X } from 'lucide-react';
import { useNotifications } from '../../hooks/useNotifications.ts';

export function NotificationToast() {
  const { toasts, dismissToast } = useNotifications();

  if (toasts.length === 0) return null;

  return (
    <div className="fixed top-[calc(var(--spacing-navbar-height)+0.5rem)] right-4 z-50 flex flex-col gap-2 w-80">
      {toasts.map((toast) => (
        <div
          key={toast.id}
          className="bg-surface-elevated border border-border-default rounded-lg shadow-lg p-3
                     animate-in slide-in-from-right duration-200"
        >
          <div className="flex items-start gap-2">
            <div className="flex-1 min-w-0">
              <p className="text-sm font-medium text-text-primary truncate">
                {toast.notification.title}
              </p>
              {toast.notification.body && (
                <p className="text-xs text-text-muted mt-0.5 line-clamp-2">
                  {toast.notification.body}
                </p>
              )}
            </div>
            <button
              onClick={() => dismissToast(toast.id)}
              className="p-0.5 text-text-muted hover:text-text-secondary transition-colors flex-shrink-0"
              aria-label="Dismiss"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      ))}
    </div>
  );
}
