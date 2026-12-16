import { useCallback, useState } from 'react';
import { Markdown } from '../components/ui/Markdown.tsx';
import { Link } from 'react-router-dom';
import { Star, Github, ExternalLink, Edit, Trash2, Globe, Lock, Gamepad2 } from 'lucide-react';
import { useGameForProject, useProjectActivity } from '@forge/sdk-react';
import { useAuth } from '../hooks/useAuth.ts';
import { projectsApi, safeHttpUrl } from '@forge/sdk';
import { CoverTile } from '../components/ui/CoverTile.tsx';
import { OverflowMenu } from '../components/ui/OverflowMenu.tsx';
import { projectCoverUrl } from '../components/projects/projectCover.ts';
import { formatDateTime, formatRelative } from '../utils/formatDate.ts';
import { ScreenshotGallery } from '../components/projects/ScreenshotGallery.tsx';
import { ReadmeViewer } from '../components/projects/ReadmeViewer.tsx';
import { LiveDemo } from '../components/projects/LiveDemo.tsx';
import { LinkedNotes } from '../components/projects/LinkedNotes.tsx';
import { ProjectCommits, ProjectStatusCards } from '../components/projects/ProjectActivityPanel.tsx';
import { ProjectStatusBadge } from '../components/projects/ProjectStatusBadge.tsx';
import { logger } from '../utils/logger.ts';
import type { ProjectWithFiles } from '@forge/sdk';

interface ProjectDetailPageProps {
  project: ProjectWithFiles;
  onEdit: () => void;
  onDelete: (id: number) => void;
  onUpdate: (project: ProjectWithFiles) => void;
  /** Saved placeholder shade for the banner when there is no real cover (fix 66). */
  shade?: number;
  onRepick?: (shade: number) => void;
}

type Tab = 'overview' | 'readme' | 'demo';

export function ProjectDetailPage({ project, onEdit, onDelete, onUpdate, shade, onRepick }: ProjectDetailPageProps) {
  const { user } = useAuth();
  const isOwner = user?.id === project.owner_id;
  const [activeTab, setActiveTab] = useState<Tab>('overview');

  // Older rows may hold non-http(s) links (javascript: etc.); never render those.
  const githubUrl = safeHttpUrl(project.github_url);
  // Item 42 + 66: one fetch feeds the status cards under the banner and the commits below.
  const activity = useProjectActivity(project.id, isOwner && !!githubUrl);
  const demoUrl = safeHttpUrl(project.demo_url);
  // Fix item 80: a game built from this project's repo gets a Play button.
  const game = useGameForProject(githubUrl);
  const hasReadme = !!githubUrl;
  const hasDemo = !!demoUrl;

  const tabs: { id: Tab; label: string; visible: boolean }[] = [
    { id: 'overview', label: 'Overview', visible: true },
    { id: 'readme', label: 'README', visible: hasReadme },
    { id: 'demo', label: 'Demo', visible: hasDemo },
  ];

  const handleDelete = useCallback(async () => {
    if (!confirm('Delete this project? This cannot be undone.')) return;
    try {
      await projectsApi.remove(project.id);
      onDelete(project.id);
    } catch (err) {
      logger.warn('ui', 'Failed to delete project', err);
    }
  }, [project.id, onDelete]);

  const handleToggleFeatured = useCallback(async () => {
    try {
      const updated = await projectsApi.toggleFeatured(project.id);
      onUpdate({ ...project, is_featured: updated.is_featured });
    } catch (err) {
      logger.warn('ui', 'Failed to toggle featured', err);
    }
  }, [project, onUpdate]);

  return (
    <div className="flex-1 overflow-y-auto">
      <div className="max-w-3xl mx-auto p-6">
        {/* Banner (fix 66): the real cover, else the hat-art tile in the project's shade. */}
        <CoverTile
          type="project"
          name={project.title}
          shade={shade}
          imageUrl={projectCoverUrl(project)}
          shape="banner"
          className="w-full h-24 sm:h-28 mb-4"
          onRepick={isOwner ? onRepick : undefined}
        />

        {/* Header */}
        <div className="flex items-start justify-between gap-2 mb-3">
          <div className="min-w-0">
            <div className="flex items-center gap-2 mb-1">
              {project.is_public ? (
                <Globe size={16} className="text-text-muted shrink-0" aria-label="Public" />
              ) : (
                <Lock size={16} className="text-text-muted shrink-0" aria-label="Private" />
              )}
              <h1 className="text-xl font-bold text-text-primary truncate">{project.title}</h1>
              <ProjectStatusBadge status={project.status} />
              {project.is_featured && (
                <span className="bg-warning/90 text-white text-xs px-1.5 py-0.5 rounded flex items-center gap-1 shrink-0">
                  <Star size={10} /> Featured
                </span>
              )}
            </div>
            <div className="text-sm text-text-muted">
              {project.owner_username && <span>by {project.owner_username}</span>}
              <span className="mx-1">&middot;</span>
              <span title={formatDateTime(project.updated_at || project.created_at)}>
                updated {formatRelative(project.updated_at || project.created_at)}
              </span>
            </div>
          </div>

          {isOwner && (
            <div className="flex items-center gap-1 shrink-0">
              <button
                onClick={handleToggleFeatured}
                className={`p-1.5 rounded transition-colors ${
                  project.is_featured ? 'text-warning hover:text-warning/80' : 'text-text-muted hover:text-text-primary'
                }`}
                title={project.is_featured ? 'Unfeature' : 'Feature'}
                aria-label={project.is_featured ? 'Unfeature' : 'Feature'}
              >
                <Star size={18} />
              </button>
              <button
                onClick={onEdit}
                className="p-1.5 rounded text-text-muted hover:text-text-primary transition-colors"
                title="Edit"
                aria-label="Edit"
              >
                <Edit size={18} />
              </button>
              <OverflowMenu
                label="Project actions"
                items={[{ label: 'Delete project', icon: <Trash2 size={14} />, onSelect: () => void handleDelete(), danger: true }]}
              />
            </div>
          )}
        </div>

        {/* Tags */}
        {project.tags.length > 0 && (
          <div className="flex flex-wrap gap-1.5 mb-4">
            {project.tags.map((tag) => (
              <span key={tag} className="text-xs bg-surface-tertiary text-text-muted px-2 py-1 rounded">
                {tag}
              </span>
            ))}
          </div>
        )}

        {/* Links */}
        {(githubUrl || demoUrl || game) && (
          <div className="flex flex-wrap items-center gap-3 mb-4">
            {game && (
              <Link
                to={`/projects/${project.id}/play`}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-accent hover:bg-accent-hover text-on-accent text-sm font-medium transition-colors"
                data-testid="project-play"
              >
                <Gamepad2 size={16} /> Play {game.title}
              </Link>
            )}
            {githubUrl && (
              <a
                href={githubUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1.5 text-sm text-accent hover:text-accent/80 transition-colors"
              >
                <Github size={16} /> GitHub
              </a>
            )}
            {demoUrl && (
              <a
                href={demoUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1.5 text-sm text-accent hover:text-accent/80 transition-colors"
              >
                <ExternalLink size={16} /> Live Demo
              </a>
            )}
          </div>
        )}

        {/* Where it's at / Next step, above the tabs and commits (fix 66). */}
        {isOwner && githubUrl && <ProjectStatusCards state={activity} />}

        {/* Tab bar — only show if there's more than one visible tab */}
        {tabs.filter((t) => t.visible).length > 1 && (
          <div className="flex gap-1 mb-6 border-b border-border-default">
            {tabs.filter((t) => t.visible).map((tab) => (
              <button
                key={tab.id}
                onClick={() => setActiveTab(tab.id)}
                className={`px-3 py-2 text-sm font-medium transition-colors border-b-2 -mb-px ${
                  activeTab === tab.id
                    ? 'border-accent text-accent'
                    : 'border-transparent text-text-muted hover:text-text-primary'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>
        )}

        {/* Tab content */}
        {activeTab === 'overview' && (
          <>
            {/* Description */}
            {project.description_md && (
              <Markdown className="mb-6">{project.description_md}</Markdown>
            )}

            {/* Item 42: where it's at + recent commits, the owner's only. */}
            {isOwner && githubUrl && <ProjectCommits state={activity} />}

            {/* The owner's linked notes (AC-16); never shown to anyone else. */}
            {isOwner && <LinkedNotes projectId={project.id} />}

            {/* Screenshot gallery + file downloads */}
            {project.files.length > 0 && (
              <div className="mb-6">
                <h2 className="text-sm font-semibold text-text-primary mb-3">Files</h2>
                <ScreenshotGallery files={project.files} />
              </div>
            )}
          </>
        )}

        {activeTab === 'readme' && githubUrl && (
          <ReadmeViewer projectId={project.id} githubUrl={githubUrl} />
        )}

        {activeTab === 'demo' && demoUrl && (
          <LiveDemo demoUrl={demoUrl} />
        )}
      </div>
    </div>
  );
}
