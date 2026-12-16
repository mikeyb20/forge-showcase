import { useState } from 'react';
import type { Todo, TodoSlot } from '@forge/sdk';
import { Modal } from '../ui/Modal.tsx';
import { Button } from '../ui/Button.tsx';
import { Input } from '../ui/Input.tsx';
import { DEFAULT_END, DEFAULT_START, endAfter } from '../todos/todoSlots.ts';

/**
 * The time box (fix list 33): book a to-do on a day, or move, unbook or tick a booked one.
 * Opens when a to-do is dropped on a day (that day, 7–8 pm unless it already has a time),
 * or when one is clicked or tapped (phones book this way, without dragging).
 */
export function TodoBookingDialog({
  todo,
  initialDate,
  busy,
  onBook,
  onUnbook,
  onDone,
  onClose,
}: {
  todo: Todo;
  initialDate: string;
  busy: boolean;
  onBook: (slot: TodoSlot) => void;
  onUnbook: () => void;
  onDone: () => void;
  onClose: () => void;
}) {
  const booked = todo.status === 'scheduled';
  const [date, setDate] = useState(initialDate);
  const [start, setStart] = useState(todo.start ?? DEFAULT_START);
  const [end, setEnd] = useState(todo.end ?? DEFAULT_END);
  const bad = !date ? 'Pick a day' : end <= start ? 'End must be after start' : '';
  const moved = !booked || date !== todo.scheduledDate || start !== todo.start || end !== todo.end;

  return (
    <Modal
      open
      onClose={onClose}
      title={booked ? 'Booked to-do' : 'Book a to-do'}
      footer={
        <>
          {booked && (
            <>
              <Button variant="ghost" onClick={onUnbook} disabled={busy}>
                Unbook
              </Button>
              <Button variant="secondary" onClick={onDone} disabled={busy}>
                Done
              </Button>
            </>
          )}
          <Button onClick={() => onBook({ date, start, end })} disabled={busy || !!bad || !moved}>
            {booked ? 'Move' : 'Book'}
          </Button>
        </>
      }
    >
      <p className="mb-4 text-text-primary break-words">{todo.text}</p>
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
        <Input id="todo-book-date" label="Day" type="date" value={date} onChange={(e) => setDate(e.target.value)} />
        <Input
          id="todo-book-start"
          label="From"
          type="time"
          value={start}
          onChange={(e) => {
            const v = e.target.value;
            // Keep the length when the start moves past the end.
            if (v && v >= end) setEnd(endAfter(v));
            setStart(v);
          }}
        />
        <Input id="todo-book-end" label="To" type="time" value={end} onChange={(e) => setEnd(e.target.value)} />
      </div>
      {bad && <p className="mt-2 text-xs text-error">{bad}</p>}
      <p className="mt-3 text-xs text-text-muted">
        Saved on your to-do list, so the morning brief and the 5 PM reminder see it. It does not add a Google Calendar event.
      </p>
    </Modal>
  );
}
