import { Moon, Monitor, Sun } from 'lucide-react';
import { useTheme } from '../../context/ThemeContext.tsx';

interface ThemeToggleProps {
  compact?: boolean;
}

const options = [
  { value: 'dark' as const, icon: Moon, label: 'Dark' },
  { value: 'system' as const, icon: Monitor, label: 'System' },
  { value: 'light' as const, icon: Sun, label: 'Light' },
];

export function ThemeToggle({ compact }: ThemeToggleProps) {
  const { theme, setTheme } = useTheme();

  return (
    <div className="flex items-center gap-1 rounded-md bg-surface-tertiary p-1">
      {options.map(({ value, icon: Icon, label }) => (
        <button
          key={value}
          onClick={() => setTheme(value)}
          aria-label={`${label} theme`}
          className={`flex items-center gap-1.5 rounded px-2 py-1 text-sm transition-colors
            ${theme === value
              ? 'bg-surface-elevated text-text-primary shadow-sm'
              : 'text-text-secondary hover:text-text-primary'
            }`}
        >
          <Icon className="w-4 h-4" />
          {!compact && <span>{label}</span>}
        </button>
      ))}
    </div>
  );
}
