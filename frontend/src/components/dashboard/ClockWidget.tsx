import { useEffect, useState } from 'react';
import { Settings, Timer } from 'lucide-react';
import { countdownText, msUntilNextMinute, parseLocalDate } from './countdown.ts';

interface ClockWidgetProps {
  config: Record<string, unknown>;
  onConfigChange: (config: Record<string, unknown>) => void;
}

/** Re-renders at each wall-clock minute boundary (re-armed every tick, so it
 *  never drifts the way a 60 s setInterval does). */
function useMinuteClock(): Date {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    const arm = () => {
      timer = setTimeout(() => {
        setNow(new Date());
        arm();
      }, msUntilNextMinute(new Date()));
    };
    arm();
    return () => clearTimeout(timer);
  }, []);
  return now;
}

const pad = (n: number) => String(n).padStart(2, '0');

export function ClockWidget({ config, onConfigChange }: ClockWidgetProps) {
  const now = useMinuteClock();
  const label = typeof config.countdownLabel === 'string' ? config.countdownLabel : '';
  const date = typeof config.countdownDate === 'string' ? config.countdownDate : '';
  const [showSettings, setShowSettings] = useState(false);
  const [labelInput, setLabelInput] = useState(label);
  const [dateInput, setDateInput] = useState(date);

  const openSettings = () => {
    setLabelInput(label);
    setDateInput(date);
    setShowSettings(true);
  };

  const save = () => {
    onConfigChange({ ...config, countdownLabel: labelInput.trim(), countdownDate: dateInput });
    setShowSettings(false);
  };

  const clear = () => {
    const next = { ...config };
    delete next.countdownLabel;
    delete next.countdownDate;
    onConfigChange(next);
    setShowSettings(false);
  };

  if (showSettings) {
    const canSave = labelInput.trim() !== '' && parseLocalDate(dateInput) !== null;
    const inputClass =
      'px-3 py-1.5 text-sm bg-surface-primary border border-border-default rounded-md text-text-primary placeholder:text-text-muted focus:outline-none focus:ring-1 focus:ring-accent';
    return (
      <div className="flex flex-col gap-2 h-full justify-center">
        <p className="text-sm text-text-secondary">Count down to:</p>
        <input
          type="text"
          value={labelInput}
          onChange={(e) => setLabelInput(e.target.value)}
          placeholder="Label, e.g. Holidays"
          aria-label="Countdown label"
          maxLength={60}
          className={inputClass}
        />
        <input
          type="date"
          value={dateInput}
          onChange={(e) => setDateInput(e.target.value)}
          aria-label="Countdown date"
          className={inputClass}
        />
        <div className="flex gap-2">
          <button
            onClick={save}
            disabled={!canSave}
            className="px-3 py-1.5 text-xs font-medium bg-accent text-on-accent rounded-md hover:bg-accent/80 disabled:opacity-50"
          >
            Save
          </button>
          {(label || date) && (
            <button onClick={clear} className="px-3 py-1.5 text-xs text-text-muted hover:text-error">
              Clear
            </button>
          )}
          <button
            onClick={() => setShowSettings(false)}
            className="px-3 py-1.5 text-xs text-text-muted hover:text-text-primary"
          >
            Cancel
          </button>
        </div>
      </div>
    );
  }

  const countdown = countdownText(label, date, now);

  return (
    <div className="relative flex flex-col items-center justify-center h-full gap-1">
      <button
        onClick={openSettings}
        aria-label="Clock settings"
        title="Countdown settings"
        className="absolute top-0 right-0 p-1 text-text-muted hover:text-text-primary"
      >
        <Settings className="w-3.5 h-3.5" />
      </button>
      <time
        dateTime={now.toISOString()}
        className="text-4xl font-bold tabular-nums text-text-primary"
      >
        {pad(now.getHours())}:{pad(now.getMinutes())}
      </time>
      <span className="text-sm text-text-secondary">
        {now.toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' })}
      </span>
      {countdown && (
        <span className="flex items-center gap-1 mt-1 text-xs text-accent">
          <Timer className="w-3.5 h-3.5" />
          {countdown}
        </span>
      )}
    </div>
  );
}
