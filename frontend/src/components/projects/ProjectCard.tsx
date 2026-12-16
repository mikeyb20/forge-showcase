import { Link } from 'react-router-dom';
import { Gamepad2, Star } from 'lucide-react';
import type { Project } from '@forge/sdk';
import { useGameForProject } from '@forge/sdk-react';
import { ProjectStatusBadge } from './ProjectStatusBadge.tsx';
import { CoverTile } from '../ui/CoverTile.tsx';
import { CompactRow } from '../ui/CompactRow.tsx';
import { formatRelative } from '../../utils/formatDate.ts';
import { projectCoverUrl } from './projectCover.ts';

interface ProjectCardProps {
  project: Project;
  isActive?: boolean;
  onClick: (id: number) => void;
  /** Saved placeholder shade (useCoverShades), used when there is no real cover. */
  shade?: number;
}

/**
 * One compact project row (fix item 66): cover (real or the hat-art tile), name, last activity,
 * status. No owner name. A Play button when the project's repo has a game build (fix item 80).
 */
export function ProjectCard({ project, isActive, onClick, shade }: ProjectCardProps) {
  const game = useGameForProject(project.github_url);
  return (
    <CompactRow
      onClick={() => onClick(project.id)}
      selected={isActive}
      leading={
        <CoverTile
          type="project"
          name={project.title}
          shade={shade}
          imageUrl={projectCoverUrl(project)}
          showType={false}
          className="w-10 rounded-lg"
        />
      }
      title={
        <span className="flex items-center gap-1.5 min-w-0">
          <span className="truncate">{project.title}</span>
          {project.is_featured && (
            <Star size={12} className="shrink-0 text-warning" aria-label="Featured" />
          )}
        </span>
      }
      meta={formatRelative(project.updated_at || project.created_at)}
      trailing={<ProjectStatusBadge status={project.status} />}
      actions={
        game ? (
          <Link
            to={`/projects/${project.id}/play`}
            className="flex items-center p-1.5 rounded text-accent hover:bg-surface-tertiary transition-colors"
            title={`Play ${game.title}`}
            aria-label={`Play ${game.title}`}
          >
            <Gamepad2 size={16} />
          </Link>
        ) : undefined
      }
    />
  );
}
