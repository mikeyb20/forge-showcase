import type { RRuleParts, Weekday } from '@forge/sdk';
import { Input } from '../ui/Input.tsx';

interface RepeatPickerProps {
  value: RRuleParts;
  onChange: (parts: RRuleParts) => void;
}

const FREQS: { value: RRuleParts['freq']; label: string }[] = [
  { value: 'none', label: 'Does not repeat' },
  { value: 'daily', label: 'Daily' },
  { value: 'weekly', label: 'Weekly' },
  { value: 'monthly', label: 'Monthly' },
  { value: 'yearly', label: 'Yearly' },
];

const UNIT: Record<RRuleParts['freq'], string> = {
  none: '',
  daily: 'day',
  weekly: 'week',
  monthly: 'month',
  yearly: 'year',
};

const WEEKDAYS: { value: Weekday; label: string }[] = [
  { value: 'SU', label: 'S' },
  { value: 'MO', label: 'M' },
  { value: 'TU', label: 'T' },
  { value: 'WE', label: 'W' },
  { value: 'TH', label: 'T' },
  { value: 'FR', label: 'F' },
  { value: 'SA', label: 'S' },
];

const selectClass =
  'bg-surface-tertiary border border-border-default rounded-md px-3 py-2 ' +
  'text-sm text-text-primary focus:outline-none focus:ring-1 focus:ring-accent';

function WeekdayToggles({
  byDay,
  onToggle,
}: {
  byDay: Weekday[];
  onToggle: (day: Weekday) => void;
}) {
  return (
    <div>
      <span className="block text-sm font-medium text-text-secondary mb-1">On days</span>
      <div className="flex gap-1">
        {WEEKDAYS.map((d, i) => {
          const active = byDay.includes(d.value);
          return (
            <button
              key={`${d.value}-${i}`}
              type="button"
              onClick={() => onToggle(d.value)}
              className={`w-9 h-9 rounded-full text-sm font-medium transition-colors
                          ${active
                            ? 'bg-accent text-on-accent'
                            : 'bg-surface-tertiary text-text-secondary hover:bg-surface-elevated'}`}
              aria-pressed={active}
              aria-label={d.value}
            >
              {d.label}
            </button>
          );
        })}
      </div>
    </div>
  );
}

function EndsRadio({
  checked,
  onSelect,
  children,
}: {
  checked: boolean;
  onSelect: () => void;
  children: React.ReactNode;
}) {
  return (
    <label className="flex items-center gap-2 text-sm text-text-primary">
      <input type="radio" name="repeat-ends" checked={checked} onChange={onSelect} />
      {children}
    </label>
  );
}

function EndsControl({
  value,
  patch,
}: {
  value: RRuleParts;
  patch: (p: Partial<RRuleParts>) => void;
}) {
  return (
    <div>
      <span className="block text-sm font-medium text-text-secondary mb-1">Ends</span>
      <div className="flex flex-col gap-2">
        <EndsRadio checked={value.ends === 'never'} onSelect={() => patch({ ends: 'never' })}>
          Never
        </EndsRadio>
        <EndsRadio checked={value.ends === 'until'} onSelect={() => patch({ ends: 'until' })}>
          On
          <input
            type="date"
            value={value.until ?? ''}
            onChange={(e) => patch({ ends: 'until', until: e.target.value || null })}
            className={selectClass}
          />
        </EndsRadio>
        <EndsRadio checked={value.ends === 'count'} onSelect={() => patch({ ends: 'count' })}>
          After
          <input
            type="number"
            min={1}
            value={value.count ?? 1}
            onChange={(e) => patch({ ends: 'count', count: Math.max(1, Number(e.target.value) || 1) })}
            className={`${selectClass} w-20`}
          />
          occurrences
        </EndsRadio>
      </div>
    </div>
  );
}

// Pure controlled UI over RRuleParts. No RRULE string handling here — buildRRule/parseRRuleParts
// live in the SDK (tested). The parent calls buildRRule(value) at save.
export function RepeatPicker({ value, onChange }: RepeatPickerProps) {
  const patch = (p: Partial<RRuleParts>) => onChange({ ...value, ...p });
  const toggleDay = (day: Weekday) => {
    const has = value.byDay.includes(day);
    patch({ byDay: has ? value.byDay.filter((d) => d !== day) : [...value.byDay, day] });
  };

  return (
    <div className="flex flex-col gap-3">
      <div>
        <label htmlFor="repeat-freq" className="block text-sm font-medium text-text-secondary mb-1">
          Repeat
        </label>
        <select
          id="repeat-freq"
          value={value.freq}
          onChange={(e) => patch({ freq: e.target.value as RRuleParts['freq'] })}
          className={selectClass}
        >
          {FREQS.map((f) => (
            <option key={f.value} value={f.value}>
              {f.label}
            </option>
          ))}
        </select>
      </div>

      {value.freq !== 'none' && (
        <>
          <div className="flex items-end gap-2">
            <div className="w-24">
              <Input
                id="repeat-interval"
                type="number"
                min={1}
                label="Every"
                value={value.interval}
                onChange={(e) => patch({ interval: Math.max(1, Number(e.target.value) || 1) })}
              />
            </div>
            <span className="pb-2 text-sm text-text-secondary">
              {UNIT[value.freq]}
              {value.interval > 1 ? 's' : ''}
            </span>
          </div>

          {value.freq === 'weekly' && <WeekdayToggles byDay={value.byDay} onToggle={toggleDay} />}

          <EndsControl value={value} patch={patch} />
        </>
      )}
    </div>
  );
}
