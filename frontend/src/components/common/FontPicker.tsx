import { Check } from 'lucide-react';
import { FONTS, FONT_NAMES } from '@forge/sdk';
import { useTheme } from '../../context/ThemeContext.tsx';

/** Font chooser for Settings > Appearance (F-33). Each option is drawn in its own font. */
export function FontPicker() {
  const { font, setFont } = useTheme();

  return (
    <div role="radiogroup" aria-label="Font" className="grid gap-3 sm:grid-cols-2">
      {FONT_NAMES.map((name) => {
        const def = FONTS[name];
        const selected = font === name;
        return (
          <button
            key={name}
            type="button"
            role="radio"
            aria-checked={selected}
            onClick={() => setFont(name)}
            style={{ fontFamily: def.web }}
            className={`flex items-center justify-between gap-2 text-left rounded-lg border px-3 py-2.5 min-h-11 transition-colors
              ${selected
                ? 'border-accent ring-2 ring-accent/40'
                : 'border-border-default hover:border-text-muted'}`}
          >
            <span className="min-w-0">
              <span className="block text-sm font-semibold text-text-primary">{def.label}</span>
              <span className="block text-xs text-text-secondary truncate">The quick brown fox, 0123456789</span>
            </span>
            {selected && <Check size={16} className="text-accent shrink-0" aria-hidden="true" />}
          </button>
        );
      })}
    </div>
  );
}
