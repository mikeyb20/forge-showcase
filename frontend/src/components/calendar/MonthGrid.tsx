import { useDroppable } from '@dnd-kit/core';
import { monthMatrix, localTimeLabel } from '@forge/sdk';
import type { DayGroup, EventInstance, MonthCell, Todo } from '@forge/sdk';
import { Card } from '../ui/Card.tsx';
import { DraggableTodo } from './CalendarTodos.tsx';
import { dayDropId } from '../todos/todoSlots.ts';

interface MonthGridProps {
  year: number;
  month: number; // 1-based
  groups: DayGroup[];
  todayKey: string;
  weekStartsOn?: number; // 0=Sun..6=Sat, default 1=Mon
  onSelectDay: (key: string) => void;
  onSelectInstance: (inst: EventInstance) => void;
  /** Booked to-dos by day (fix list 33). Given only inside the Calendar page's drag context. */
  todosByDay?: Map<string, Todo[]>;
  onSelectTodo?: (t: Todo) => void;
  todosReadOnly?: boolean;
  /** Phone month (fix list 67): dots per day instead of chips; tapping a day selects it. */
  compact?: boolean;
  /** The selected day in the phone month. */
  selectedKey?: string;
}

// Weekday header labels, indexed 0=Sun..6=Sat.
const WEEKDAY_LABELS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MAX_CHIPS = 3;

// Fix list 67 (K1): title first, the time small after it ("Stand-up · 8:30 AM"), so a narrow
// cell cuts the time, not the name.
function EventChip({ inst, onSelect }: { inst: EventInstance; onSelect: () => void }) {
  const time = inst.allDay ? '' : localTimeLabel(inst.startUtc);
  return (
    <span
      role="button"
      tabIndex={0}
      onClick={(e) => {
        e.stopPropagation();
        onSelect();
      }}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          e.stopPropagation();
          onSelect();
        }
      }}
      className="block truncate rounded px-1 py-0.5 text-xs bg-accent-muted text-accent hover:bg-accent/20"
      title={time ? `${inst.title} · ${time}` : inst.title}
    >
      <span className="font-medium">{inst.title}</span>
      {time && <span className="ml-1 text-[0.7rem] text-text-muted">· {time}</span>}
    </span>
  );
}

/** Today's number: on-accent on the accent circle in every theme (fix list 67, K2). */
function dayNumberClass(isToday: boolean, inMonth: boolean): string {
  if (isToday) return 'bg-accent text-on-accent font-semibold';
  return inMonth ? 'text-text-primary' : 'text-text-muted';
}

const MAX_DOTS = 3;

/** Phone month (K1): a dot per event (up to 3, then "+"), booked to-dos as a warning dot. */
function DayDots({ events, todos }: { events: number; todos: number }) {
  if (events + todos === 0) return null;
  const dots = Math.min(events, MAX_DOTS);
  return (
    <span className="flex items-center justify-center gap-0.5 h-2" aria-hidden="true">
      {Array.from({ length: dots }, (_, i) => (
        <span key={i} className="w-1.5 h-1.5 rounded-full bg-accent" />
      ))}
      {todos > 0 && <span className="w-1.5 h-1.5 rounded-full bg-warning" />}
      {events > MAX_DOTS && <span className="text-[0.6rem] leading-none text-text-muted">+</span>}
    </span>
  );
}

type DayCellProps = {
  cell: MonthCell;
  items: EventInstance[];
  todos: Todo[];
  onSelectDay: (key: string) => void;
  onSelectInstance: (inst: EventInstance) => void;
  onSelectTodo?: (t: Todo) => void;
  todosReadOnly?: boolean;
  dropRef?: (el: HTMLElement | null) => void;
  isOver?: boolean;
  compact?: boolean;
  selected?: boolean;
};

/** A day that takes dropped to-dos (fix list 33). */
function DroppableDayCell(props: Omit<DayCellProps, 'dropRef' | 'isOver'>) {
  const { setNodeRef, isOver } = useDroppable({ id: dayDropId(props.cell.key) });
  return <DayCell {...props} dropRef={setNodeRef} isOver={isOver} />;
}

function DayCell({
  cell,
  items,
  todos,
  onSelectDay,
  onSelectInstance,
  onSelectTodo,
  todosReadOnly,
  dropRef,
  isOver,
  compact,
  selected,
}: DayCellProps) {
  if (compact) {
    const count = items.length + (onSelectTodo ? todos.length : 0);
    return (
      <button
        type="button"
        ref={dropRef}
        onClick={() => onSelectDay(cell.key)}
        aria-pressed={selected}
        aria-label={`${cell.key}${count ? `, ${count} ${count === 1 ? 'item' : 'items'}` : ''}`}
        className={`min-h-12 border-b border-r border-border-default py-1 flex flex-col items-center gap-1
                    transition-colors hover:bg-surface-tertiary min-w-0
                    ${cell.inMonth ? '' : 'bg-surface-primary/40'}
                    ${selected && !cell.isToday ? 'bg-accent-muted' : ''}
                    ${isOver ? 'outline-2 outline-dashed outline-accent -outline-offset-2 bg-accent/10' : ''}`}
      >
        <span
          className={`text-xs font-medium rounded-full w-6 h-6 flex items-center justify-center
                      ${dayNumberClass(cell.isToday, cell.inMonth)}`}
        >
          {cell.day}
        </span>
        <DayDots events={items.length} todos={onSelectTodo ? todos.length : 0} />
      </button>
    );
  }
  const shown = items.slice(0, MAX_CHIPS);
  const extra = items.length - shown.length;
  return (
    <button
      type="button"
      ref={dropRef}
      onClick={() => onSelectDay(cell.key)}
      className={`min-h-24 border-b border-r border-border-default p-1.5 text-left align-top
                  flex flex-col gap-1 transition-colors hover:bg-surface-tertiary min-w-0
                  ${cell.inMonth ? '' : 'bg-surface-primary/40'}
                  ${isOver ? 'outline-2 outline-dashed outline-accent -outline-offset-2 bg-accent/10' : ''}`}
    >
      <span
        className={`text-xs font-medium self-start rounded-full w-6 h-6 flex items-center justify-center
                    ${dayNumberClass(cell.isToday, cell.inMonth)}`}
      >
        {cell.day}
      </span>
      {shown.map((inst, i) => (
        <EventChip
          key={`${inst.eventId}-${inst.startUtc}-${i}`}
          inst={inst}
          onSelect={() => onSelectInstance(inst)}
        />
      ))}
      {extra > 0 && <span className="text-xs text-text-muted px-1">+{extra} more</span>}
      {onSelectTodo &&
        todos.map((t) => (
          <DraggableTodo key={t.id} todo={t} variant="chip" onSelect={onSelectTodo} disabled={todosReadOnly} />
        ))}
    </button>
  );
}

export function MonthGrid({
  year,
  month,
  groups,
  todayKey,
  weekStartsOn = 1,
  onSelectDay,
  onSelectInstance,
  todosByDay,
  onSelectTodo,
  todosReadOnly,
  compact,
  selectedKey,
}: MonthGridProps) {
  const cells = monthMatrix(year, month, weekStartsOn, todayKey);
  const byKey = new Map(groups.map((g) => [g.key, g.items]));
  const headers = Array.from({ length: 7 }, (_, i) => WEEKDAY_LABELS[(weekStartsOn + i) % 7]);

  return (
    <Card className="p-0 overflow-hidden">
      <div className="grid grid-cols-7 border-b border-border-default">
        {headers.map((label) => (
          <div
            key={label}
            className="px-1 sm:px-2 py-2 text-center text-xs font-semibold uppercase tracking-wide text-text-muted"
          >
            {label}
          </div>
        ))}
      </div>
      <div className="grid grid-cols-7">
        {cells.map((cell) => {
          const props = {
            cell,
            items: byKey.get(cell.key) ?? [],
            todos: todosByDay?.get(cell.key) ?? [],
            onSelectDay,
            onSelectInstance,
            onSelectTodo,
            todosReadOnly,
            compact,
            selected: compact ? cell.key === selectedKey : undefined,
          };
          return todosByDay && onSelectTodo && !todosReadOnly
            ? <DroppableDayCell key={cell.key} {...props} />
            : <DayCell key={cell.key} {...props} />;
        })}
      </div>
    </Card>
  );
}
