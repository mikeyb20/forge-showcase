import { LayoutGrid, List } from 'lucide-react';

export type ViewMode = 'grid' | 'list';

interface ViewToggleProps {
  mode: ViewMode;
  onChange: (mode: ViewMode) => void;
}

export function ViewToggle({ mode, onChange }: ViewToggleProps) {
  return (
    <div className="flex border border-border-default rounded-md overflow-hidden">
      <button
        onClick={() => onChange('grid')}
        className={`p-1.5 ${mode === 'grid' ? 'bg-accent text-on-accent' : 'text-text-muted hover:bg-surface-secondary'}`}
        title="Grid view"
      >
        <LayoutGrid size={16} />
      </button>
      <button
        onClick={() => onChange('list')}
        className={`p-1.5 ${mode === 'list' ? 'bg-accent text-on-accent' : 'text-text-muted hover:bg-surface-secondary'}`}
        title="List view"
      >
        <List size={16} />
      </button>
    </div>
  );
}
