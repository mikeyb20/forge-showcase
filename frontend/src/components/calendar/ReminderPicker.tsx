interface ReminderPickerProps {
  offsets: number[]; // minutes-before the occurrence start
  onChange: (offsets: number[]) => void;
}

const PRESETS: { minutes: number; label: string }[] = [
  { minutes: 0, label: 'At start' },
  { minutes: 10, label: '10 min' },
  { minutes: 30, label: '30 min' },
  { minutes: 60, label: '1 hour' },
  { minutes: 1440, label: '1 day' },
  { minutes: 10080, label: '1 week' },
];

// Server caps reminders at 5 (ReminderService::MAX_REMINDERS).
const MAX_REMINDERS = 5;

// Toggle preset chips; emits a sorted, deduped offsets array (minutes-before).
export function ReminderPicker({ offsets, onChange }: ReminderPickerProps) {
  const set = new Set(offsets);

  const toggle = (minutes: number) => {
    const next = new Set(set);
    if (next.has(minutes)) next.delete(minutes);
    else {
      if (next.size >= MAX_REMINDERS) return; // at cap — adding is disabled below
      next.add(minutes);
    }
    onChange([...next].sort((a, b) => a - b));
  };

  const atCap = set.size >= MAX_REMINDERS;

  return (
    <div>
      <span className="block text-sm font-medium text-text-secondary mb-1">Reminders</span>
      <div className="flex flex-wrap gap-2">
        {PRESETS.map((p) => {
          const active = set.has(p.minutes);
          const disabled = !active && atCap;
          return (
            <button
              key={p.minutes}
              type="button"
              onClick={() => toggle(p.minutes)}
              disabled={disabled}
              aria-pressed={active}
              className={`rounded-full px-3 py-1 text-sm font-medium transition-colors
                          disabled:opacity-40 disabled:cursor-not-allowed
                          ${active
                            ? 'bg-accent text-on-accent'
                            : 'bg-surface-tertiary text-text-secondary hover:bg-surface-elevated'}`}
            >
              {p.label}
            </button>
          );
        })}
      </div>
      {atCap && (
        <p className="mt-1 text-xs text-text-muted">Maximum of {MAX_REMINDERS} reminders.</p>
      )}
    </div>
  );
}
