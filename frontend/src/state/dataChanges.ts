import { useEffect, useRef } from 'react';

/**
 * Shared change keys for data shown in more than one place (F-28, AC-127):
 * the My day column, the dashboard widgets and the Calendar page. Whoever
 * changes the data calls notifyDataChanged; every view that shows it reloads.
 * No WebSocket here: a view in this tab learns of the change at once, and
 * each view still loads from REST on mount.
 */
export type DataKey = 'todos' | 'events';

const target = new EventTarget();

export function notifyDataChanged(key: DataKey): void {
  target.dispatchEvent(new Event(key));
}

/** Calls `onChange` whenever `key` changes, until unmount. */
export function useOnDataChanged(key: DataKey, onChange: () => void): void {
  const ref = useRef(onChange);
  useEffect(() => {
    ref.current = onChange;
  });
  useEffect(() => {
    const handler = () => ref.current();
    target.addEventListener(key, handler);
    return () => target.removeEventListener(key, handler);
  }, [key]);
}
