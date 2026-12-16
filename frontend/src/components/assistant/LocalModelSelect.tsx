import { useState } from 'react';
import { localModelOptionLabel } from '@forge/sdk';
import type { AssistantLocalModel } from '@forge/sdk';

const OTHER = '__other__';

/**
 * A local model name picked from the installed models (fix list 24), with "Other…" for a name
 * the list doesn't have (an Ollama tag, a model not downloaded yet). With `defaultLabel` an
 * empty value means "the local settings' model" and is offered first.
 */
export function LocalModelSelect({
  label,
  value,
  models,
  defaultLabel,
  className,
  onChange,
}: {
  label: string;
  value: string;
  models: readonly AssistantLocalModel[];
  defaultLabel?: string;
  className: string;
  onChange: (model: string) => void;
}) {
  const known = value === '' ? defaultLabel !== undefined : models.some((m) => m.id === value);
  const [otherPicked, setOtherPicked] = useState(false);
  const other = otherPicked || !known;

  return (
    <div className="flex flex-col gap-2 min-w-0 w-full">
      <select
        aria-label={label}
        className={className}
        value={other ? OTHER : value}
        onChange={(e) => {
          const v = e.target.value;
          if (v === OTHER) {
            setOtherPicked(true);
            return;
          }
          setOtherPicked(false);
          onChange(v);
        }}
      >
        {defaultLabel !== undefined && <option value="">{defaultLabel}</option>}
        {models.map((m) => (
          <option key={m.id} value={m.id}>
            {localModelOptionLabel(m)}
          </option>
        ))}
        <option value={OTHER}>Other…</option>
      </select>
      {other && (
        <input
          aria-label={`${label} name`}
          className={className}
          value={value}
          placeholder="Model name, as the endpoint knows it"
          onChange={(e) => onChange(e.target.value.trim())}
        />
      )}
    </div>
  );
}
