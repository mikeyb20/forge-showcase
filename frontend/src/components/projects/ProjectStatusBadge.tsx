import type { ProjectStatus } from '@forge/sdk';

const LABELS: Record<ProjectStatus, string> = {
  active: 'Active',
  shipped: 'Shipped',
  paused: 'Paused',
  retired: 'Retired',
};

const STYLES: Record<ProjectStatus, string> = {
  active: 'bg-accent-muted text-accent',
  shipped: 'bg-success/15 text-success',
  paused: 'bg-warning/15 text-warning',
  retired: 'bg-surface-tertiary text-text-muted',
};

/** The project's status (fix-list item 42); nothing when it has none. */
export function ProjectStatusBadge({ status }: { status?: ProjectStatus | null }) {
  if (!status || !(status in LABELS)) return null;
  return (
    <span
      className={`px-1.5 py-0.5 rounded text-xs font-medium shrink-0 ${STYLES[status]}`}
      data-testid="project-status"
    >
      {LABELS[status]}
    </span>
  );
}
