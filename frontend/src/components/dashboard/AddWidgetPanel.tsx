import { X, CloudSun, Rss, Calendar, Activity, Clock, HardDrive, Plus, Music, StickyNote, AlarmClock, DollarSign, ListTodo, FolderGit2, Newspaper, Gauge } from 'lucide-react';
import { WIDGET_REGISTRY } from '../../widgetRegistry.ts';
import type { WidgetType } from '@forge/sdk';
import { useAuth } from '../../hooks/useAuth.ts';

const ICON_MAP: Record<string, React.FC<{ className?: string }>> = {
  CloudSun,
  Rss,
  Calendar,
  Activity,
  Clock,
  HardDrive,
  Music,
  StickyNote,
  AlarmClock,
  DollarSign,
  ListTodo,
  FolderGit2,
  Newspaper,
  Gauge,
};

interface AddWidgetPanelProps {
  onAdd: (type: WidgetType) => void;
  onClose: () => void;
}

export function AddWidgetPanel({ onAdd, onClose }: AddWidgetPanelProps) {
  const { user } = useAuth();
  const isAdmin = user?.role === 'admin';
  // Admin-only widgets (e.g. assistant_usage, AC-137) are not offered to members.
  const entries = WIDGET_REGISTRY.filter((entry) => isAdmin || !entry.adminOnly);
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50">
      <div className="bg-surface-primary rounded-lg border border-border-default shadow-lg w-full max-w-md mx-4">
        <div className="flex items-center justify-between px-4 py-3 border-b border-border-default">
          <h2 className="text-lg font-semibold text-text-primary">Add widget</h2>
          <button
            onClick={onClose}
            aria-label="Close"
            className="p-1 text-text-muted hover:text-text-primary rounded transition-colors"
          >
            <X className="w-5 h-5" />
          </button>
        </div>
        <div className="p-4 space-y-2 max-h-96 overflow-y-auto">
          {entries.map((entry) => {
            const Icon = ICON_MAP[entry.icon] ?? Activity;
            return (
              <div
                key={entry.type}
                className="flex items-center gap-3 p-3 rounded-lg hover:bg-surface-secondary transition-colors"
              >
                <div className="flex-shrink-0 w-10 h-10 rounded-lg bg-surface-tertiary flex items-center justify-center">
                  <Icon className="w-5 h-5 text-text-secondary" />
                </div>
                <div className="flex-1 min-w-0">
                  <p className="text-sm font-medium text-text-primary">{entry.label}</p>
                  <p className="text-xs text-text-muted">{entry.description}</p>
                </div>
                {/* Tonal, not filled: a list of equal choices has no single main action (fix 52/60). */}
                <button
                  onClick={() => onAdd(entry.type)}
                  aria-label={`Add ${entry.label}`}
                  className="flex items-center gap-1 px-3 py-1.5 text-xs font-medium rounded-md bg-tonal text-on-tonal ring-1 ring-inset ring-tonal-border hover:bg-tonal-hover transition-colors"
                >
                  <Plus className="w-3.5 h-3.5" />
                  Add
                </button>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
