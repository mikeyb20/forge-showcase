import { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import { Check, LayoutDashboard, Pencil, Plus } from 'lucide-react';
import { useAuth } from '../hooks/useAuth.ts';
import { AppShell } from '../components/layout/AppShell.tsx';
import { WidgetGrid } from '../components/dashboard/WidgetGrid.tsx';
import { AddWidgetPanel } from '../components/dashboard/AddWidgetPanel.tsx';
import { dashboardApi } from '@forge/sdk';
import { WIDGET_REGISTRY } from '../widgetRegistry.ts';
import type { WidgetConfig, WidgetType } from '@forge/sdk';
import { getDisplayName } from '../utils/user.ts';
import { logger } from '../utils/logger.ts';
import { findBestPosition } from '../utils/widgetPlacement.ts';
import { Button } from '../components/ui/Button.tsx';
import { ErrorState } from '../components/ui/ErrorState.tsx';
import { useMediaQuery } from '../hooks/useMediaQuery.ts';
import { useLocalStorage } from '../hooks/useLocalStorage.ts';
import { MY_DAY_COLLAPSED_KEY, MY_DAY_QUERY } from '../components/layout/myDay.ts';
import { MY_DAY_DUPLICATES, dashboardDate, greetingFor } from '../components/dashboard/dashboardView.ts';

const NO_HIDDEN: readonly WidgetType[] = [];
const ADMIN_ONLY_TYPES: readonly WidgetType[] = WIDGET_REGISTRY.filter((e) => e.adminOnly).map(
  (e) => e.type,
);

function SkeletonCard() {
  return (
    <div className="bg-surface-secondary rounded-lg border border-border-default p-4">
      <div className="animate-pulse space-y-3">
        <div className="h-4 bg-surface-tertiary rounded w-1/2" />
        <div className="h-8 bg-surface-tertiary rounded w-3/4" />
        <div className="h-3 bg-surface-tertiary rounded w-2/3" />
      </div>
    </div>
  );
}

export function DashboardPage() {
  const { user } = useAuth();
  const [widgets, setWidgets] = useState<WidgetConfig[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [reloadKey, setReloadKey] = useState(0);
  const [showAddPanel, setShowAddPanel] = useState(false);
  const [editing, setEditing] = useState(false);
  const loadedRef = useRef(false);
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  // My day (>= 1536 px, not folded) already shows the agenda and to-dos, so those widgets step
  // aside while it's on screen (fix item 60). The fold state is read when the page opens.
  const myDayWide = useMediaQuery(MY_DAY_QUERY);
  const [myDayFolded] = useLocalStorage(MY_DAY_COLLAPSED_KEY, false);
  // Admin-only widgets (server stats, Assistant usage) stay off a member's grid even if an
  // older layout still lists them: their routes answer 403 for members.
  const isAdmin = user?.role === 'admin';
  const hiddenTypes = useMemo(() => {
    const base = myDayWide && !myDayFolded ? MY_DAY_DUPLICATES : NO_HIDDEN;
    return isAdmin ? base : [...base, ...ADMIN_ONLY_TYPES];
  }, [myDayWide, myDayFolded, isAdmin]);
  const now = new Date();

  useEffect(() => {
    let cancelled = false;

    dashboardApi.getWidgets()
      .then((data) => {
        if (!cancelled) {
          setWidgets(data.widgets);
          setLoadError('');
          setLoading(false);
          // Delay setting loadedRef to skip the mount-time onLayoutChange from react-grid-layout
          requestAnimationFrame(() => {
            loadedRef.current = true;
          });
        }
      })
      .catch((err) => {
        if (!cancelled) {
          logger.error('ui', 'Failed to load dashboard widgets', err);
          setLoadError(err instanceof Error && err.message ? err.message : 'The server did not answer.');
          setLoading(false);
        }
      });

    return () => {
      cancelled = true;
      if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
    };
  }, [reloadKey]);

  const debouncedSave = useCallback((updatedWidgets: WidgetConfig[]) => {
    if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
    saveTimerRef.current = setTimeout(() => {
      dashboardApi.saveWidgets(updatedWidgets).catch((err) => {
        logger.error('ui', 'Failed to save dashboard layout', err);
      });
    }, 1000);
  }, []);

  const handleLayoutChange = useCallback((updatedWidgets: WidgetConfig[]) => {
    if (!loadedRef.current) return;
    setWidgets(updatedWidgets);
    debouncedSave(updatedWidgets);
  }, [debouncedSave]);

  const handleAddWidget = useCallback((type: WidgetType) => {
    const reg = WIDGET_REGISTRY.find((r) => r.type === type);
    if (!reg) return;

    const pos = findBestPosition(
      widgets.map((w) => ({ x: w.position_x, y: w.position_y, w: w.width, h: w.height })),
      reg.defaultWidth,
    );
    const newWidget: WidgetConfig = {
      widget_type: type,
      position_x: pos.x,
      position_y: pos.y,
      width: reg.defaultWidth,
      height: reg.defaultHeight,
      config: {},
    };

    const updated = [...widgets, newWidget];
    setWidgets(updated);
    setShowAddPanel(false);
    debouncedSave(updated);
  }, [widgets, debouncedSave]);

  const handleRemoveWidget = useCallback((index: number) => {
    const updated = widgets.filter((_, i) => i !== index);
    setWidgets(updated);
    debouncedSave(updated);
  }, [widgets, debouncedSave]);

  return (
    <AppShell>
      <div className="p-4 sm:p-6">
        <div className="flex items-start justify-between gap-3 mb-6">
          <div className="min-w-0 flex flex-col sm:flex-row sm:items-baseline sm:gap-3">
            <h1 className="text-2xl font-semibold text-text-primary">
              {greetingFor(now)}, {getDisplayName(user)}
            </h1>
            <p className="text-sm text-text-muted">{dashboardDate(now)}</p>
          </div>
          {!loading && !loadError && widgets.length > 0 && (
            <div className="flex items-center gap-2 flex-shrink-0">
              {editing ? (
                <>
                  <Button
                    variant="tonal"
                    className="!px-3 text-sm"
                    onClick={() => setShowAddPanel(true)}
                    aria-label="Add widget"
                  >
                    <Plus className="w-4 h-4" aria-hidden="true" />
                    <span className="hidden sm:inline">Add widget</span>
                  </Button>
                  <Button className="!px-3 text-sm" onClick={() => setEditing(false)}>
                    <Check className="w-4 h-4" aria-hidden="true" />
                    Done
                  </Button>
                </>
              ) : (
                <Button
                  variant="tonal"
                  className="!px-3 text-sm"
                  onClick={() => setEditing(true)}
                  aria-label="Edit layout"
                >
                  <Pencil className="w-4 h-4" aria-hidden="true" />
                  <span className="hidden sm:inline">Edit layout</span>
                </Button>
              )}
            </div>
          )}
        </div>

        {loading ? (
          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-4">
            <SkeletonCard />
            <SkeletonCard />
            <SkeletonCard />
            <SkeletonCard />
          </div>
        ) : loadError ? (
          <ErrorState
            title="Couldn't load your dashboard"
            description={loadError}
            onRetry={() => {
              setLoading(true);
              setReloadKey((k) => k + 1);
            }}
          />
        ) : widgets.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-20 text-text-muted">
            <LayoutDashboard className="w-16 h-16 mb-4" />
            <p className="text-lg mb-2">No widgets yet</p>
            <p className="text-sm mb-6">Add your first widget to customize your dashboard</p>
            <Button onClick={() => setShowAddPanel(true)}>
              <Plus className="w-4 h-4" aria-hidden="true" />
              Add widget
            </Button>
          </div>
        ) : (
          <WidgetGrid
            widgets={widgets}
            onLayoutChange={handleLayoutChange}
            onRemove={handleRemoveWidget}
            editing={editing}
            hiddenTypes={hiddenTypes}
          />
        )}

        {showAddPanel && (
          <AddWidgetPanel
            onAdd={handleAddWidget}
            onClose={() => setShowAddPanel(false)}
          />
        )}
      </div>
    </AppShell>
  );
}
