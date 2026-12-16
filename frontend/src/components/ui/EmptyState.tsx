import { BrandHat } from '../brand/BrandHat.tsx';

interface EmptyStateProps {
  icon?: React.ReactNode;
  title: string;
  description?: string;
  action?: React.ReactNode;
}

// Mirrors docs/ui_design_guide.md §Empty States. No icon given: the brand hat.
export function EmptyState({ icon, title, description, action }: EmptyStateProps) {
  return (
    <div className="flex flex-col items-center justify-center py-16 text-text-muted">
      <div className="mb-4 opacity-50">{icon ?? <BrandHat className="w-12 h-12" />}</div>
      <p className="text-lg font-medium mb-1 text-text-secondary">{title}</p>
      {description && <p className="text-sm mb-4">{description}</p>}
      {action}
    </div>
  );
}
