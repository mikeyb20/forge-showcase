import { localTimeLabel } from '@forge/sdk';
import type { DayGroup, EventInstance, Todo } from '@forge/sdk';
import { CalendarDays, ListTodo, Plus, Repeat } from 'lucide-react';
import { Button } from '../ui/Button.tsx';
import { CompactRow } from '../ui/CompactRow.tsx';
import { Card } from '../ui/Card.tsx';
import { ListRow } from '../ui/ListRow.tsx';
import { EmptyState } from '../ui/EmptyState.tsx';

interface AgendaListProps {
  groups: DayGroup[];
  onSelectInstance: (inst: EventInstance) => void;
}

export function AgendaList({ groups, onSelectInstance }: AgendaListProps) {
  if (groups.length === 0) {
    return (
      <EmptyState
        icon={<CalendarDays className="w-10 h-10" />}
        title="No upcoming events"
        description="Create an event with the “New event” button above."
      />
    );
  }

  return (
    <div className="flex flex-col gap-4">
      {groups.map((group) => (
        <div key={group.key}>
          <h3 className="px-1 pb-1 text-sm font-semibold text-text-secondary">{group.label}</h3>
          <Card className="p-0 divide-y divide-border-default overflow-hidden">
            {group.items.map((inst, i) => {
              const repeats = inst.rrule ? (
                <Repeat className="w-4 h-4 text-text-muted" aria-label="Repeats" />
              ) : undefined;
              return (
                <ListRow
                  key={`${inst.eventId}-${inst.startUtc}-${i}`}
                  title={inst.title}
                  subtitle={inst.allDay ? 'All day' : localTimeLabel(inst.startUtc)}
                  trailing={repeats}
                  onClick={() => onSelectInstance(inst)}
                />
              );
            })}
          </Card>
        </div>
      ))}
    </div>
  );
}

interface DayEventsProps {
  /** The day's heading, e.g. "Thursday, December 10". */
  label: string;
  items: EventInstance[];
  /** Booked to-dos on that day (fix list 33). */
  todos?: Todo[];
  onSelectInstance: (inst: EventInstance) => void;
  onSelectTodo?: (t: Todo) => void;
  onNew: () => void;
}

/**
 * Phone month (fix list 67, K1): the tapped day's events under the dot grid, title first and the
 * time on the muted line, plus that day's booked to-dos and a tonal "New event" for the day.
 */
export function DayEvents({ label, items, todos = [], onSelectInstance, onSelectTodo, onNew }: DayEventsProps) {
  return (
    <section aria-label={`Events on ${label}`} className="mt-4">
      <div className="flex items-center gap-2 px-1 pb-1">
        <h3 className="flex-1 min-w-0 truncate text-sm font-semibold text-text-secondary">{label}</h3>
        <Button variant="tonal" className="!px-3 !py-1 text-sm" onClick={onNew}>
          <Plus className="w-4 h-4" aria-hidden="true" />
          New event
        </Button>
      </div>
      {items.length === 0 && todos.length === 0 ? (
        <p className="px-1 py-3 text-sm text-text-muted">Nothing on this day</p>
      ) : (
        <Card className="p-0 divide-y divide-border-default overflow-hidden">
          {items.map((inst, i) => (
            <CompactRow
              key={`${inst.eventId}-${inst.startUtc}-${i}`}
              title={inst.title}
              meta={inst.allDay ? 'All day' : localTimeLabel(inst.startUtc)}
              trailing={inst.rrule ? <Repeat className="w-4 h-4 text-text-muted" aria-label="Repeats" /> : undefined}
              onClick={() => onSelectInstance(inst)}
            />
          ))}
          {todos.map((t) => (
            <CompactRow
              key={t.id}
              leading={<ListTodo className="w-4 h-4 text-warning shrink-0" aria-hidden="true" />}
              title={t.text}
              meta={t.start ? `To-do · ${t.start}${t.end ? `–${t.end}` : ''}` : 'To-do'}
              onClick={onSelectTodo ? () => onSelectTodo(t) : undefined}
            />
          ))}
        </Card>
      )}
    </section>
  );
}
