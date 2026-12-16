import { useMemo, useRef, useState, useEffect, useCallback } from 'react';
import GridLayout from 'react-grid-layout';
import type { LayoutItem, Layout } from 'react-grid-layout';
import 'react-grid-layout/css/styles.css';
import 'react-resizable/css/styles.css';
import { HardDrive } from 'lucide-react';
import { WidgetWrapper } from './WidgetWrapper.tsx';
import { WeatherWidget } from './WeatherWidget.tsx';
import { RSSWidget } from './RSSWidget.tsx';
import { CalendarWidget } from './CalendarWidget.tsx';
import { SystemStatsWidget } from './SystemStatsWidget.tsx';
import { ActivityWidget } from './ActivityWidget.tsx';
import { NowPlayingWidget } from './NowPlayingWidget.tsx';
import { QuickNotesWidget } from './QuickNotesWidget.tsx';
import { ClockWidget } from './ClockWidget.tsx';
import { FxRateWidget } from './FxRateWidget.tsx';
import { TodosWidget } from './TodosWidget.tsx';
import { FocusProjectsWidget } from './FocusProjectsWidget.tsx';
import { TodaysBriefWidget } from './TodaysBriefWidget.tsx';
import { AssistantUsageWidget } from './AssistantUsageWidget.tsx';
import { WIDGET_REGISTRY } from '../../widgetRegistry.ts';
import { GRID_COLS } from '../../utils/widgetPlacement.ts';
import { GRID_MARGIN, GRID_ROW_HEIGHT, fitRows } from './dashboardView.ts';
import type { WidgetConfig, WidgetType } from '@forge/sdk';

/** Below this container width the grid renders as a single full-width column
 *  in reading order, with drag/resize disabled (touch scroll must win) and the
 *  derived layout never persisted — the saved 4-col arrangement stays canonical. */
const STACKED_BREAKPOINT = 640;

const PLACEHOLDER_ICONS: Record<string, React.FC<{ className?: string }>> = {
  HardDrive,
};

interface WidgetGridProps {
  widgets: WidgetConfig[];
  onLayoutChange: (widgets: WidgetConfig[]) => void;
  onRemove: (index: number) => void;
  /**
   * Edit layout mode (fix item 60). Only then can widgets be dragged, resized or removed, and only
   * then is the layout saved. Outside it every widget shrinks to fit its content (never past its
   * saved height), and that fitted layout is never saved.
   */
  editing?: boolean;
  /** Widget types to leave out of view (still saved), e.g. what My day already shows. */
  hiddenTypes?: readonly WidgetType[];
}

export function WidgetGrid({
  widgets,
  onLayoutChange,
  onRemove,
  editing = false,
  hiddenTypes = [],
}: WidgetGridProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [containerWidth, setContainerWidth] = useState(800);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const observer = new ResizeObserver((entries) => {
      for (const entry of entries) {
        setContainerWidth(entry.contentRect.width);
      }
    });
    observer.observe(el);
    setContainerWidth(el.clientWidth);
    return () => observer.disconnect();
  }, []);

  const stacked = containerWidth < STACKED_BREAKPOINT;

  // Pixel height each widget's content needs, keyed by widget index (reported by WidgetWrapper).
  const [needPx, setNeedPx] = useState<Record<number, number>>({});
  // One stable callback per index, so a wrapper's measuring effect doesn't restart every render.
  const widgetCount = widgets.length;
  const measurers = useMemo(
    () =>
      Array.from({ length: widgetCount }, (_, index) => (px: number) =>
        setNeedPx((prev) => (prev[index] === px ? prev : { ...prev, [index]: px }))),
    [widgetCount],
  );

  const visible = useMemo(
    () => widgets.map((w, i) => ({ w, i })).filter(({ w }) => !hiddenTypes.includes(w.widget_type)),
    [widgets, hiddenTypes],
  );

  const layout: LayoutItem[] = useMemo(() => {
    const rowsFor = (w: WidgetConfig, i: number) => {
      if (editing) return w.height;
      const reg = WIDGET_REGISTRY.find((r) => r.type === w.widget_type);
      return fitRows(needPx[i] ?? 0, 0, w.height, reg?.minHeight ?? 1);
    };
    if (stacked) {
      const ordered = [...visible].sort(
        (a, b) => a.w.position_y - b.w.position_y || a.w.position_x - b.w.position_x,
      );
      let y = 0;
      return ordered.map(({ w, i }) => {
        const h = rowsFor(w, i);
        const item: LayoutItem = { i: String(i), x: 0, y, w: 1, h };
        y += h;
        return item;
      });
    }
    return visible.map(({ w, i }) => {
      const reg = WIDGET_REGISTRY.find((r) => r.type === w.widget_type);
      const h = rowsFor(w, i);
      return {
        i: String(i),
        x: w.position_x,
        y: w.position_y,
        w: w.width,
        h,
        minW: reg?.minWidth ?? 1,
        minH: Math.min(reg?.minHeight ?? 1, h),
        maxW: reg?.maxWidth ?? 4,
        maxH: reg?.maxHeight ?? 4,
      };
    });
  }, [visible, stacked, editing, needPx]);

  const handleLayoutChange = (newLayout: Layout) => {
    // Only a layout the user arranged in edit mode is saved: the stacked phone column and the
    // fitted heights outside edit mode are derived from the saved one.
    if (stacked || !editing) return;
    if (newLayout.length !== visible.length) return;

    const updated = widgets.map((w, i) => {
      const layoutItem = newLayout.find((l) => l.i === String(i));
      if (!layoutItem) return w;
      return {
        ...w,
        position_x: layoutItem.x,
        position_y: layoutItem.y,
        width: layoutItem.w,
        height: layoutItem.h,
      };
    });

    onLayoutChange(updated);
  };

  const handleConfigChange = useCallback((index: number, newConfig: Record<string, unknown>) => {
    const updated = widgets.map((w, i) => {
      if (i !== index) return w;
      return { ...w, config: newConfig };
    });
    onLayoutChange(updated);
  }, [widgets, onLayoutChange]);

  const renderWidgetContent = (w: WidgetConfig, index: number) => {
    switch (w.widget_type) {
      case 'weather':
        return (
          <WeatherWidget
            config={w.config}
            onConfigChange={(cfg) => handleConfigChange(index, cfg)}
          />
        );
      case 'rss_feed':
        return <RSSWidget />;
      case 'calendar':
        return <CalendarWidget />;
      case 'system_stats':
        return <SystemStatsWidget />;
      case 'recent_activity':
        return (
          <ActivityWidget
            config={w.config}
            onConfigChange={(cfg) => handleConfigChange(index, cfg)}
          />
        );
      case 'now_playing':
        return <NowPlayingWidget />;
      case 'quick_notes':
        return <QuickNotesWidget />;
      case 'clock':
        return (
          <ClockWidget
            config={w.config}
            onConfigChange={(cfg) => handleConfigChange(index, cfg)}
          />
        );
      case 'fx_rate':
        return (
          <FxRateWidget
            config={w.config}
            onConfigChange={(cfg) => handleConfigChange(index, cfg)}
          />
        );
      case 'todos':
        return <TodosWidget />;
      case 'focus_projects':
        return <FocusProjectsWidget />;
      case 'todays_brief':
        return <TodaysBriefWidget />;
      case 'assistant_usage':
        return <AssistantUsageWidget />;
      default: {
        const reg = WIDGET_REGISTRY.find((r) => r.type === w.widget_type);
        const Icon = reg ? (PLACEHOLDER_ICONS[reg.icon] ?? HardDrive) : HardDrive;
        return (
          <div className="flex flex-col items-center justify-center h-full gap-2 text-text-muted">
            <Icon className="w-8 h-8" />
            <span className="text-xs">Coming soon</span>
          </div>
        );
      }
    }
  };

  return (
    <div ref={containerRef}>
      <GridLayout
        className="layout"
        layout={layout}
        width={containerWidth}
        gridConfig={{
          cols: stacked ? 1 : GRID_COLS,
          rowHeight: GRID_ROW_HEIGHT,
          margin: [GRID_MARGIN, GRID_MARGIN] as const,
        }}
        dragConfig={{
          enabled: editing && !stacked,
          handle: '.widget-drag-handle',
        }}
        resizeConfig={{
          enabled: editing && !stacked,
        }}
        onLayoutChange={handleLayoutChange}
      >
        {visible.map(({ w, i }) => {
          const reg = WIDGET_REGISTRY.find((r) => r.type === w.widget_type);
          const label = reg?.label ?? w.widget_type;

          return (
            <div key={String(i)}>
              <WidgetWrapper
                title={label}
                onRemove={() => onRemove(i)}
                editing={editing}
                onMeasure={measurers[i]}
              >
                {renderWidgetContent(w, i)}
              </WidgetWrapper>
            </div>
          );
        })}
      </GridLayout>
    </div>
  );
}
