import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  DndContext,
  KeyboardSensor,
  PointerSensor,
  TouchSensor,
  pointerWithin,
  rectIntersection,
  useSensor,
  useSensors,
} from '@dnd-kit/core';
import type { CollisionDetection, DragEndEvent } from '@dnd-kit/core';
import { useParams, useNavigate } from 'react-router-dom';
import { ChevronLeft, ChevronRight, Plus } from 'lucide-react';
import {
  eventsApi,
  monthRangeUtc,
  groupInstancesByDay,
  localDateKey,
  type EventInstance,
  type DayGroup,
  type Todo,
  type TodoSlot,
} from '@forge/sdk';
import { Button } from '../ui/Button.tsx';
import { Skeleton } from '../ui/Skeleton.tsx';
import { MonthGrid } from './MonthGrid.tsx';
import { AgendaList, DayEvents } from './AgendaList.tsx';
import { ErrorState } from '../ui/ErrorState.tsx';
import { useMediaQuery } from '../../hooks/useMediaQuery.ts';
import { EventEditor } from './EventEditor.tsx';
import { notifyDataChanged, useOnDataChanged } from '../../state/dataChanges.ts';
import { useTodos } from '../todos/useTodos.ts';
import { TodoError } from '../todos/TodoList.tsx';
import { CalendarTodos } from './CalendarTodos.tsx';
import { todoDropAction, type TodoDragData } from '../todos/todoSlots.ts';
import { TodoBookingDialog } from './TodoBookingDialog.tsx';

type View = 'month' | 'agenda';

const MONTH_NAMES = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];

const DAY_MS = 86_400_000;

// The day under the finger or pointer wins, not the one the dragged row overlaps most;
// the keyboard sensor has no pointer, so it falls back to overlap.
const dropTarget: CollisionDetection = (args) => {
  const hits = pointerWithin(args);
  return hits.length > 0 ? hits : rectIntersection(args);
};
const AGENDA_DAYS = 60;

/** Phone width: below Tailwind's sm (640 px). */
const PHONE_QUERY = '(max-width: 639px)';

/** Fix list 67: on a phone the Calendar opens on Agenda (Michael's pick); wider screens on Month. */
function initialView(): View {
  return typeof window !== 'undefined' && window.matchMedia?.(PHONE_QUERY).matches ? 'agenda' : 'month';
}

/** "Thursday, December 10" for a YYYY-MM-DD key (local day). */
function dayHeading(key: string): string {
  const [y, m, d] = key.split('-').map(Number);
  if (!y || !m || !d) return key;
  return new Date(y, m - 1, d).toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' });
}

function monthKey(year: number, month: number, day = 1): string {
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

interface EditorState {
  open: boolean;
  mode: 'create' | 'edit';
  eventId?: number;
  dateKey?: string;
}

const closedEditor: EditorState = { open: false, mode: 'create' };

// A reminder/notification link can deep-link to /calendar/:eventId. We seed the editor from the
// route param at mount (these links load fresh) rather than in an effect, keeping setState out of
// effects. In-app param changes while already mounted are not re-read (no such links exist).
function editorFromRoute(routeEventId: string | undefined): EditorState {
  const id = Number(routeEventId);
  if (routeEventId && Number.isFinite(id) && id > 0) {
    return { open: true, mode: 'edit', eventId: id };
  }
  return closedEditor;
}

function useCalendarCursor() {
  const [cursor, setCursor] = useState(() => {
    const d = new Date();
    return { year: d.getFullYear(), month: d.getMonth() + 1 };
  });
  const shift = (delta: number) =>
    setCursor((c) => {
      const m0 = c.month - 1 + delta;
      return { year: c.year + Math.floor(m0 / 12), month: (((m0 % 12) + 12) % 12) + 1 };
    });
  const reset = () => {
    const d = new Date();
    setCursor({ year: d.getFullYear(), month: d.getMonth() + 1 });
  };
  const label = `${MONTH_NAMES[cursor.month - 1]} ${cursor.year}`;
  return { cursor, shift, reset, label };
}

function useEventInstances(view: View, year: number, month: number) {
  const [instances, setInstances] = useState<EventInstance[]>([]);
  const [truncated, setTruncated] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const refetch = useCallback(async () => {
    setLoading(true);
    const w =
      view === 'month'
        ? monthRangeUtc(year, month)
        : {
            fromUtc: new Date().toISOString(),
            toUtc: new Date(Date.now() + AGENDA_DAYS * DAY_MS).toISOString(),
          };
    try {
      const res = await eventsApi.instances({ from: w.fromUtc, to: w.toUtc, limit: 500 });
      setInstances(res.instances);
      setTruncated(res.truncated);
      setError('');
    } catch (e) {
      setInstances([]);
      setTruncated(false);
      setError(e instanceof Error && e.message ? e.message : 'The events could not be loaded.');
    } finally {
      setLoading(false);
    }
  }, [view, year, month]);
  useEffect(() => {
    void refetch();
  }, [refetch]);
  // AC-127: events added in My day or the dashboard widget show here without a reload.
  useOnDataChanged('events', () => void refetch());
  return { instances, truncated, loading, error, refetch };
}

function ViewToggleButton({
  current,
  value,
  label,
  onSelect,
}: {
  current: View;
  value: View;
  label: string;
  onSelect: (v: View) => void;
}) {
  const active = current === value;
  return (
    <button
      onClick={() => onSelect(value)}
      className={`px-3 py-1.5 text-sm font-medium transition-colors ${
        active
          ? 'bg-accent text-on-accent'
          : 'bg-surface-tertiary text-text-secondary hover:bg-surface-elevated'
      }`}
    >
      {label}
    </button>
  );
}

function CalendarHeader({
  view,
  setView,
  label,
  showNav,
  onPrev,
  onNext,
  onToday,
  onNew,
}: {
  view: View;
  setView: (v: View) => void;
  label: string;
  showNav: boolean;
  onPrev: () => void;
  onNext: () => void;
  onToday: () => void;
  onNew: () => void;
}) {
  return (
    <div className="flex flex-wrap items-center gap-3 mb-4">
      {/* The page name is in the header (AC-69); the controls row starts with the month nav. */}
      <h1 className="sr-only">Calendar</h1>
      {/* Fix list 48: at phone width the nav takes the whole first row and the month name
          gives way (smaller, then cut with "…"), so Today never leaves the screen. */}
      {showNav && (
        <div className="flex items-center gap-1 min-w-0 w-full sm:w-auto">
          <Button variant="ghost" onClick={onPrev} aria-label="Previous month" className="!px-2 sm:!px-4 shrink-0">
            <ChevronLeft className="w-4 h-4" />
          </Button>
          <span className="min-w-0 flex-1 sm:flex-none sm:min-w-44 truncate text-center text-lg sm:text-xl font-semibold">
            {label}
          </span>
          <Button variant="ghost" onClick={onNext} aria-label="Next month" className="!px-2 sm:!px-4 shrink-0">
            <ChevronRight className="w-4 h-4" />
          </Button>
          <Button variant="secondary" onClick={onToday} className="!px-3 sm:!px-4 shrink-0">
            Today
          </Button>
        </div>
      )}
      <div className="ml-auto flex items-center gap-2">
        <div className="flex rounded-md border border-border-default overflow-hidden">
          <ViewToggleButton current={view} value="month" label="Month" onSelect={setView} />
          <ViewToggleButton current={view} value="agenda" label="Agenda" onSelect={setView} />
        </div>
        <Button onClick={onNew}>
          <Plus className="w-4 h-4" />
          New event
        </Button>
      </div>
    </div>
  );
}

function CalendarBody({
  loading,
  error,
  onRetry,
  phone,
  selectedKey,
  onNewOn,
  view,
  year,
  month,
  groups,
  todayKey,
  onSelectDay,
  onSelectInstance,
  todosByDay,
  onSelectTodo,
  todosReadOnly,
}: {
  todosByDay: Map<string, Todo[]>;
  onSelectTodo: (t: Todo) => void;
  todosReadOnly: boolean;
  loading: boolean;
  error: string;
  onRetry: () => void;
  phone: boolean;
  selectedKey: string;
  onNewOn: (key: string) => void;
  view: View;
  year: number;
  month: number;
  groups: DayGroup[];
  todayKey: string;
  onSelectDay: (key: string) => void;
  onSelectInstance: (inst: EventInstance) => void;
}) {
  if (loading) return <Skeleton className="h-96 w-full" />;
  if (error) {
    return <ErrorState title="Couldn't load your events" description={error} onRetry={onRetry} />;
  }
  if (view === 'month') {
    const grid = (
      <MonthGrid
        year={year}
        month={month}
        groups={groups}
        todayKey={todayKey}
        onSelectDay={onSelectDay}
        onSelectInstance={onSelectInstance}
        todosByDay={todosByDay}
        onSelectTodo={onSelectTodo}
        todosReadOnly={todosReadOnly}
        compact={phone}
        selectedKey={selectedKey}
      />
    );
    if (!phone) return grid;
    // Phone month (fix list 67): dots in the grid, the tapped day's events listed under it.
    const day = groups.find((g) => g.key === selectedKey);
    return (
      <>
        {grid}
        <DayEvents
          label={dayHeading(selectedKey)}
          items={day?.items ?? []}
          todos={todosByDay.get(selectedKey) ?? []}
          onSelectInstance={onSelectInstance}
          onSelectTodo={onSelectTodo}
          onNew={() => onNewOn(selectedKey)}
        />
      </>
    );
  }
  return <AgendaList groups={groups} onSelectInstance={onSelectInstance} />;
}

function CalendarEditorMount({
  editor,
  onClose,
  onSaved,
}: {
  editor: EditorState;
  onClose: () => void;
  onSaved: () => void;
}) {
  if (!editor.open) return null;
  return (
    <EventEditor
      key={`${editor.mode}:${editor.eventId ?? editor.dateKey ?? 'new'}`}
      mode={editor.mode}
      eventId={editor.eventId}
      initialDateKey={editor.dateKey}
      onClose={onClose}
      onSaved={onSaved}
    />
  );
}

export function CalendarView() {
  const { eventId: routeEventId } = useParams();
  const navigate = useNavigate();
  const [view, setView] = useState<View>(initialView);
  const phone = useMediaQuery(PHONE_QUERY);
  const [picked, setPicked] = useState<string | null>(null);
  const [editor, setEditor] = useState<EditorState>(() => editorFromRoute(routeEventId));
  const { cursor, shift, reset, label } = useCalendarCursor();
  const { instances, truncated, loading, error, refetch } = useEventInstances(
    view,
    cursor.year,
    cursor.month,
  );

  const todayKey = localDateKey(new Date().toISOString());
  // The phone month's selected day: the tapped one while it is in the shown month, else today
  // (when today is in it), else the 1st.
  const inShownMonth = (k: string) => k.startsWith(monthKey(cursor.year, cursor.month).slice(0, 8));
  const selectedKey =
    picked && inShownMonth(picked) ? picked : inShownMonth(todayKey) ? todayKey : monthKey(cursor.year, cursor.month);
  const groups = groupInstancesByDay(instances);

  // Fix list 33: to-dos on the Calendar page. Unbooked ones sit beside the month; drag one
  // onto a day (or tap it) to book it, drag a booked chip back to unbook it.
  const todos = useTodos();
  const [booking, setBooking] = useState<{ todo: Todo; date: string } | null>(null);
  const unbooked = todos.open.filter((t) => t.status !== 'scheduled');
  const todosByDay = useMemo(() => {
    const m = new Map<string, Todo[]>();
    for (const t of todos.open) {
      if (t.status !== 'scheduled' || !t.scheduledDate) continue;
      m.set(t.scheduledDate, [...(m.get(t.scheduledDate) ?? []), t]);
    }
    for (const list of m.values()) list.sort((a, b) => (a.start ?? '').localeCompare(b.start ?? ''));
    return m;
  }, [todos.open]);
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 8 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 250, tolerance: 8 } }),
    useSensor(KeyboardSensor),
  );
  const onDragEnd = (e: DragEndEvent) => {
    const data = e.active.data.current as TodoDragData | undefined;
    if (!data) return;
    const action = todoDropAction(data.todo, e.over ? String(e.over.id) : null);
    if (action?.kind === 'unbook') void todos.unschedule(data.todo);
    if (action?.kind === 'book') setBooking({ todo: data.todo, date: action.date });
  };
  const selectTodo = (t: Todo) => setBooking({ todo: t, date: t.scheduledDate ?? todayKey });
  const book = async (slot: TodoSlot) => {
    if (!booking) return;
    if (await todos.schedule(booking.todo, slot)) setBooking(null);
  };

  const closeEditor = () => {
    setEditor(closedEditor);
    if (routeEventId) navigate('/calendar', { replace: true });
  };

  return (
    <DndContext sensors={sensors} collisionDetection={dropTarget} onDragEnd={onDragEnd}>
    <div className="p-6 max-w-7xl mx-auto">
      <CalendarHeader
        view={view}
        setView={setView}
        label={label}
        showNav={view === 'month'}
        onPrev={() => shift(-1)}
        onNext={() => shift(1)}
        onToday={reset}
        onNew={() => setEditor({ open: true, mode: 'create', dateKey: todayKey })}
      />

      {truncated && (
        <p className="mb-2 text-xs text-warning">
          Some events were truncated — narrow the window to see all.
        </p>
      )}

      {todos.error && todos.page && <TodoError todos={todos} className="mb-2 text-xs" />}

      <div className="flex flex-col-reverse lg:flex-row gap-4 items-start">
      <div className="flex-1 min-w-0 w-full">
      <CalendarBody
        todosByDay={todosByDay}
        onSelectTodo={selectTodo}
        todosReadOnly={todos.readOnly}
        loading={loading}
        error={error}
        onRetry={() => void refetch()}
        phone={phone}
        selectedKey={selectedKey}
        onNewOn={(key) => setEditor({ open: true, mode: 'create', dateKey: key })}
        view={view}
        year={cursor.year}
        month={cursor.month}
        groups={groups}
        todayKey={todayKey}
        onSelectDay={(key) =>
          phone ? setPicked(key) : setEditor({ open: true, mode: 'create', dateKey: key })
        }
        onSelectInstance={(inst) => setEditor({ open: true, mode: 'edit', eventId: inst.eventId })}
      />
      </div>
      <aside className="w-full lg:w-64 flex-shrink-0">
        <CalendarTodos
          items={unbooked}
          loaded={todos.page !== null}
          error={todos.error}
          readOnly={todos.readOnly}
          onSelect={selectTodo}
        />
      </aside>
      </div>

      {booking && (
        <TodoBookingDialog
          key={`${booking.todo.id}:${booking.date}`}
          todo={booking.todo}
          initialDate={booking.date}
          busy={todos.busy.has(booking.todo.id)}
          onBook={(slot) => void book(slot)}
          onUnbook={() => void todos.unschedule(booking.todo).then((t) => t && setBooking(null))}
          onDone={() => void todos.toggle(booking.todo).then(() => setBooking(null))}
          onClose={() => setBooking(null)}
        />
      )}

      <CalendarEditorMount
        editor={editor}
        onClose={closeEditor}
        onSaved={() => {
          closeEditor();
          notifyDataChanged('events');
        }}
      />
    </div>
    </DndContext>
  );
}
