import { useEffect, useState } from 'react';
import { ChevronLeft, ChevronRight, Plus } from 'lucide-react';
import { SdkError, eventsApi, localDateKey, localTimeLabel } from '@forge/sdk';
import type { EventInstance } from '@forge/sdk';
import { EventEditor } from '../calendar/EventEditor.tsx';
import { useLocalStorage } from '../../hooks/useLocalStorage.ts';
import { useMediaQuery } from '../../hooks/useMediaQuery.ts';
import { notifyDataChanged, useOnDataChanged } from '../../state/dataChanges.ts';
import { logger } from '../../utils/logger.ts';
import { MY_DAY_COLLAPSED_KEY, MY_DAY_QUERY, myDayWindow } from './myDay.ts';
import { TodoList } from '../todos/TodoList.tsx';
import { useTodos } from '../todos/useTodos.ts';


function timeRange(inst: EventInstance): string {
  if (inst.allDay) return 'All day';
  const start = localTimeLabel(inst.startUtc);
  return inst.endUtc > inst.startUtc ? `${start} – ${localTimeLabel(inst.endUtc)}` : start;
}

function errorText(err: unknown, fallback: string): string {
  if (err instanceof SdkError && err.message) return err.message;
  return err instanceof Error && err.message ? err.message : fallback;
}

/**
 * "My day" (F-28): the signed-in user's own agenda for today and tomorrow and
 * their open to-dos, on the right of every signed-in page at 1536 px and up.
 * Nothing is fetched while the window is narrower or the column is folded (NF-18).
 */
export function MyDayRail() {
  const wide = useMediaQuery(MY_DAY_QUERY);
  const [collapsed, setCollapsed] = useLocalStorage(MY_DAY_COLLAPSED_KEY, false);
  if (!wide) return null;
  if (collapsed) {
    return (
      <aside
        aria-label="My day"
        className="w-8 flex-shrink-0 border-l border-border-default bg-surface-secondary flex flex-col items-center pt-3"
      >
        <button
          type="button"
          onClick={() => setCollapsed(false)}
          aria-label="Open My day"
          aria-expanded={false}
          className="p-1 rounded text-text-muted hover:text-text-primary hover:bg-surface-tertiary"
        >
          <ChevronLeft className="w-4 h-4" />
        </button>
      </aside>
    );
  }
  return <MyDayPanel onFold={() => setCollapsed(true)} />;
}

/** Today's and tomorrow's events for My day; reloads when an event changes elsewhere (AC-127). */
function useMyDayEvents(from: string, to: string) {
  const [events, setEvents] = useState<EventInstance[] | null>(null);
  const [eventsError, setEventsError] = useState('');
  const [version, setVersion] = useState(0);
  useEffect(() => {
    let live = true;
    eventsApi
      .instances({ from, to, limit: 100 })
      .then((res) => {
        if (!live) return;
        setEvents(res.instances);
        setEventsError('');
      })
      .catch((err: unknown) => {
        if (!live) return;
        setEventsError(errorText(err, 'Could not load the agenda'));
        logger.warn('api', 'My day agenda failed', err);
      });
    return () => {
      live = false;
    };
  }, [from, to, version]);
  useOnDataChanged('events', () => setVersion((v) => v + 1));
  return { events, eventsError };
}

function MyDayPanel({ onFold }: { onFold: () => void }) {
  const [now, setNow] = useState(() => new Date());
  // A panel left open past midnight moves to the new day (its window and "done today").
  useEffect(() => {
    const t = setInterval(() => {
      setNow((prev) => {
        const d = new Date();
        return d.toDateString() === prev.toDateString() ? prev : d;
      });
    }, 60_000);
    return () => clearInterval(t);
  }, []);
  const win = myDayWindow(now);
  const { events, eventsError } = useMyDayEvents(win.from, win.to);
  // Fix list 33: the same list, chips and tick/untick as the dashboard widget.
  // Only the open list loads up front, so the column stays at two requests (NF-18).
  const todos = useTodos();
  const [creatingEvent, setCreatingEvent] = useState(false);


  const days = [
    { key: win.todayKey, label: 'Today' },
    { key: win.tomorrowKey, label: 'Tomorrow' },
  ];
  const dateLabel = now.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' });

  return (
    <aside
      aria-label="My day"
      className="w-72 flex-shrink-0 border-l border-border-default bg-surface-secondary overflow-y-auto px-4 py-4 text-sm"
    >
      <div className="flex items-center justify-between mb-3">
        <h2 className="font-semibold text-text-primary">My day</h2>
        <button
          type="button"
          onClick={onFold}
          aria-label="Fold My day"
          aria-expanded={true}
          className="p-1 rounded text-text-muted hover:text-text-primary hover:bg-surface-tertiary"
        >
          <ChevronRight className="w-4 h-4" />
        </button>
      </div>

      <section aria-label="Agenda">
        <div className="flex items-center justify-between mb-2">
          <h3 className="text-xs font-medium uppercase tracking-wide text-text-muted">Agenda · {dateLabel}</h3>
          <button
            type="button"
            onClick={() => setCreatingEvent(true)}
            aria-label="Add event"
            className="p-0.5 rounded text-text-muted hover:text-text-primary hover:bg-surface-tertiary"
          >
            <Plus className="w-3.5 h-3.5" />
          </button>
        </div>
        {eventsError && !events ? (
          <p className="text-xs text-text-muted">{eventsError}</p>
        ) : !events ? (
          <p className="text-xs text-text-muted">Loading…</p>
        ) : (
          days.map((d) => {
            const list = events.filter((e) => localDateKey(e.startUtc) === d.key);
            return (
              <div key={d.key} className="mb-3">
                <div className="text-xs text-text-secondary mb-1">{d.label}</div>
                {list.length === 0 ? (
                  <p className="text-xs text-text-muted">Nothing booked</p>
                ) : (
                  <ul className="space-y-1.5">
                    {list.map((e) => (
                      <li key={`${e.eventId}:${e.startUtc}`} className="border-l-2 border-accent pl-2.5">
                        <div className="text-text-primary font-medium truncate">{e.title}</div>
                        <div className="text-xs text-text-muted">{timeRange(e)}</div>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            );
          })
        )}
      </section>

      <section aria-label="To-dos" className="mt-2">
        <h3 className="text-xs font-medium uppercase tracking-wide text-text-muted mb-2">To-dos</h3>
        <TodoList todos={todos} size="compact" now={now} />
      </section>

      {creatingEvent && (
        <EventEditor
          mode="create"
          initialDateKey={win.todayKey}
          onClose={() => setCreatingEvent(false)}
          onSaved={() => {
            setCreatingEvent(false);
            notifyDataChanged('events');
          }}
        />
      )}
    </aside>
  );
}
