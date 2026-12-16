import { Check } from 'lucide-react';
import { THEMES, THEME_NAMES } from '@forge/sdk';
import { useTheme } from '../../context/ThemeContext.tsx';

/** Colour-palette chooser for Settings > Appearance. Swatches follow the current light/dark mode. */
export function PalettePicker() {
  const { palette, setPalette, resolvedTheme } = useTheme();

  return (
    <div role="radiogroup" aria-label="Colour theme" className="grid gap-3 sm:grid-cols-3">
      {THEME_NAMES.map((name) => {
        const def = THEMES[name];
        const c = def[resolvedTheme];
        const selected = palette === name;
        return (
          <button
            key={name}
            type="button"
            role="radio"
            aria-checked={selected}
            onClick={() => setPalette(name)}
            className={`relative flex flex-col justify-start text-left rounded-lg border p-3 min-h-11 transition-colors
              ${selected
                ? 'border-accent ring-2 ring-accent/40'
                : 'border-border-default hover:border-text-muted'}`}
          >
            <div
              className="h-16 rounded-md mb-3 flex items-end gap-1.5 p-2"
              style={{ background: c.surfacePrimary, border: `1px solid ${c.borderSubtle}` }}
              aria-hidden="true"
            >
              <span className="h-3 w-10 rounded-full" style={{ background: c.textPrimary }} />
              <span className="h-3 w-6 rounded-full" style={{ background: c.textSecondary }} />
              <span className="ml-auto h-6 w-6 rounded-full" style={{ background: c.accent }} />
              <span className="h-6 w-6 rounded-full" style={{ background: c.accentSecondary }} />
            </div>
            <div className="flex items-center gap-2">
              <span className="text-sm font-medium text-text-primary">{def.label}</span>
              {selected && <Check size={16} className="text-accent" aria-hidden="true" />}
            </div>
            <p className="text-xs text-text-secondary mt-1">{def.description}</p>
          </button>
        );
      })}
    </div>
  );
}
