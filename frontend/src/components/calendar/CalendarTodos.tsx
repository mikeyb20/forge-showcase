import { useDraggable, useDroppable } from '@dnd-kit/core';
import { useState } from 'react';
import { GripVertical, Info } from 'lucide-react';
import type { Todo } from '@forge/sdk';
import { UNBOOKED_DROP_ID, slotLabel, type TodoDragData } from '../todos/todoSlots.ts';


/** One draggable to-do: a row in the side list, or a chip on a day. Click or tap opens the time box. */
export function DraggableTodo({
  todo,
  variant,
  onSelect,
  disabled,
}: {
  todo: Todo;
  variant: 'row' | 'chip';
  onSelect: (t: Todo) => void;
  disabled?: boolean;
}) {
  const { attributes, listeners, setNodeRef, transform, isDragging } = useDraggable({
    id: `todo:${todo.id}:${variant}`,
    data: { todo } satisfies TodoDragData,
    disabled,
  });
  const style = transform ? { transform: `translate3d(${transform.x}px, ${transform.y}px, 0)` } : undefined;
  const open = (e: React.MouseEvent | React.KeyboardEvent) => {
    e.stopPropagation();
    onSelect(todo);
  };
  if (variant === 'chip') {
    return (
      <span
        ref={setNodeRef}
        style={style}
        {...listeners}
        {...attributes}
        role="button"
        tabIndex={0}
        aria-label={`Booked to-do: ${todo.text}, ${slotLabel(todo)}`}
        onClick={open}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            open(e);
          }
        }}
        className={`block truncate rounded px-1 py-0.5 text-xs border border-dashed border-warning bg-warning/15 text-warning touch-none ${
          isDragging ? 'opacity-60 relative z-10' : ''
        }`}
        title={todo.text}
      >
        {todo.start && <span className="mr-1 opacity-80 hidden sm:inline">{todo.start}</span>}
        {todo.text}
      </span>
    );
  }
  return (
    <li
      ref={setNodeRef}
      style={style}
      className={`flex items-center gap-1.5 rounded px-1.5 py-1 bg-surface-primary border border-border-default ${
        isDragging ? 'opacity-60 relative z-10 shadow-overlay' : ''
      }`}
    >
      <span
        {...listeners}
        {...attributes}
        aria-label={`Drag to a day: ${todo.text}`}
        className="cursor-grab text-text-muted touch-none"
      >
        <GripVertical className="w-3.5 h-3.5" />
      </span>
      <button
        type="button"
        onClick={open}
        className="flex-1 min-w-0 text-left text-sm text-text-primary break-words hover:text-accent"
        aria-label={`Book: ${todo.text}`}
      >
        {todo.text}
      </button>
    </li>
  );
}

/**
 * The Calendar page's to-do list (fix list 33): every open to-do that is not booked.
 * Drag one onto a day to book it; drag a booked chip back here to unbook it.
 * Fix list 68 (K3): one slim "To-dos to book (N)" line when there is nothing to book, and the
 * how-to sits behind an ⓘ instead of always showing.
 */
export function CalendarTodos({
  items,
  loaded,
  error,
  readOnly,
  onSelect,
}: {
  items: Todo[];
  loaded: boolean;
  error: string;
  readOnly: boolean;
  onSelect: (t: Todo) => void;
}) {
  const { setNodeRef, isOver } = useDroppable({ id: UNBOOKED_DROP_ID });
  const [help, setHelp] = useState(false);
  const empty = loaded && items.length === 0;
  const howTo = readOnly
    ? 'Read-only here.'
    : 'Drag onto a day, or tap one to book it. Drag a booked one back here to unbook.';
  return (
    <section
      ref={setNodeRef}
      aria-label="Unbooked to-dos"
      className={`rounded-lg border border-border-default bg-surface-secondary ${empty ? 'px-3 py-1.5' : 'p-3'} ${
        isOver ? 'ring-2 ring-accent' : ''
      }`}
    >
      <div className="flex items-center gap-2">
        <h2 className="flex-1 min-w-0 text-sm text-text-secondary">
          To-dos to book{loaded ? ` (${items.length})` : ''}
        </h2>
        <button
          type="button"
          onClick={() => setHelp((h) => !h)}
          aria-expanded={help}
          aria-label="How to book to-dos"
          title={howTo}
          className="shrink-0 rounded-full p-1 text-text-muted hover:text-text-primary hover:bg-surface-tertiary"
        >
          <Info className="w-4 h-4" aria-hidden="true" />
        </button>
      </div>
      {help && <p className="mt-1 text-xs text-text-muted">{howTo}</p>}
      {!loaded ? (
        error ? (
          <p role="alert" className="mt-1 text-sm text-error">
            {error}
          </p>
        ) : (
          <p className="mt-1 text-sm text-text-muted">Loading…</p>
        )
      ) : (
        items.length > 0 && (
          <ul className="mt-2 space-y-1 max-h-[60vh] overflow-y-auto">
            {items.map((t) => (
              <DraggableTodo key={t.id} todo={t} variant="row" onSelect={onSelect} disabled={readOnly} />
            ))}
          </ul>
        )
      )}
    </section>
  );
}
