import { AlertTriangle } from 'lucide-react';
import { Button } from './Button.tsx';

interface ErrorStateProps {
  title?: string;
  /** What went wrong, in plain words (e.g. the server's message). */
  description?: string;
  /** Shows a "Try again" button. */
  onRetry?: () => void;
  /** Any other action (e.g. a link back to the list). */
  action?: React.ReactNode;
  icon?: React.ReactNode;
}

/**
 * The sibling of EmptyState for a failed load (fix item 53): never leave a page on an endless
 * "Loading…". Same layout as EmptyState so the two swap cleanly.
 */
export function ErrorState({
  title = "Couldn't load this",
  description,
  onRetry,
  action,
  icon,
}: ErrorStateProps) {
  return (
    <div role="alert" className="flex flex-col items-center justify-center py-16 text-text-muted text-center">
      <div className="mb-4 text-error opacity-80">{icon ?? <AlertTriangle className="w-12 h-12" aria-hidden="true" />}</div>
      <p className="text-lg font-medium mb-1 text-text-secondary">{title}</p>
      {description && <p className="text-sm mb-4 max-w-md">{description}</p>}
      {(onRetry || action) && (
        <div className="flex items-center gap-2">
          {onRetry && (
            <Button variant="tonal" onClick={onRetry}>
              Try again
            </Button>
          )}
          {action}
        </div>
      )}
    </div>
  );
}
