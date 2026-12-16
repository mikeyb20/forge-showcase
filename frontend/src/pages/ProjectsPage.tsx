import { useCallback, useEffect, useState } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import { ArrowLeft, Github, Plus, Star, Tag } from 'lucide-react';
import { AppShell } from '../components/layout/AppShell.tsx';
import { ProjectCard } from '../components/projects/ProjectCard.tsx';
import { ProjectEditor } from '../components/projects/ProjectEditor.tsx';
import { AddFromGithub } from '../components/projects/AddFromGithub.tsx';
import { useAuth } from '../hooks/useAuth.ts';
import { ProjectDetailPage } from './ProjectDetailPage.tsx';
import { coverKey, errorMessage, projectsApi } from '@forge/sdk';
import { useCoverShades } from '@forge/sdk-react';
import { ErrorState } from '../components/ui/ErrorState.tsx';
import { Showcase } from '../components/projects/Showcase.tsx';
import { logger } from '../utils/logger.ts';
import { mergeProjects } from './mergeProjects.ts';
import type { Project, ProjectWithFiles, ProjectListResponse } from '@forge/sdk';

type ViewMode = 'detail' | 'create' | 'edit' | 'github';

export function ProjectsPage() {
  const { projectId } = useParams<{ projectId?: string }>();
  const navigate = useNavigate();
  const { user } = useAuth();
  const isAdmin = user?.role === 'admin';

  const [projects, setProjects] = useState<Project[]>([]);
  const [loading, setLoading] = useState(true);
  const [activeProject, setActiveProject] = useState<ProjectWithFiles | null>(null);
  const [viewMode, setViewMode] = useState<ViewMode>('detail');
  const [tagFilter, setTagFilter] = useState('');
  const [featuredOnly, setFeaturedOnly] = useState(false);
  const [hasMore, setHasMore] = useState(false);
  const [nextCursor, setNextCursor] = useState<string | undefined>();
  const [listError, setListError] = useState<string | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [projectError, setProjectError] = useState<string | null>(null);
  const { shades, setShade } = useCoverShades(
    'project',
    projects.filter((p) => !p.cover_image_path).map((p) => coverKey(p)),
  );

  // Load project list
  const loadProjects = useCallback(async (cursor?: string) => {
    try {
      const params: { tag?: string; featured?: boolean; cursor?: string } = {};
      if (tagFilter) params.tag = tagFilter;
      if (featuredOnly) params.featured = true;
      if (cursor) params.cursor = cursor;

      if (cursor) setLoadingMore(true);
      else setListError(null);
      const data: ProjectListResponse = await projectsApi.list(params);
      if (cursor) {
        setProjects((prev) => mergeProjects(prev, data.projects, 'end'));
      } else {
        setProjects(mergeProjects([], data.projects, 'end'));
      }
      setHasMore(data.has_more);
      setNextCursor(data.next_cursor);
    } catch (e) {
      logger.warn('ui', 'Failed to load projects', e);
      if (!cursor) setListError(errorMessage(e, "Couldn't load your projects"));
    } finally {
      setLoading(false);
      setLoadingMore(false);
    }
  }, [tagFilter, featuredOnly]);

  useEffect(() => {
    setLoading(true);
    loadProjects();
  }, [loadProjects]);

  // Load active project when URL changes
  useEffect(() => {
    if (!projectId) {
      setActiveProject(null);
      setViewMode('detail');
      return;
    }
    const id = parseInt(projectId, 10);
    setProjectError(null);
    if (isNaN(id)) {
      setProjectError('Project not found');
      return;
    }

    let live = true;
    projectsApi.get(id).then((data) => {
      if (!live) return;
      setActiveProject(data);
      setViewMode('detail');
    }).catch((e) => {
      logger.warn('ui', 'Failed to load project', e);
      if (!live) return;
      setActiveProject(null);
      setProjectError(errorMessage(e, "Couldn't open this project"));
    });
    return () => { live = false; };
  }, [projectId]);

  const handleSelect = useCallback((id: number) => {
    navigate(`/projects/${id}`);
    setViewMode('detail');
  }, [navigate]);

  const handleCreate = useCallback(() => {
    setViewMode('create');
    setActiveProject(null);
  }, []);

  // Add from GitHub (F-21): admins only.
  const handleAddFromGithub = useCallback(() => {
    setViewMode('github');
    setActiveProject(null);
  }, []);

  const handleGithubAdded = useCallback((added: Project) => {
    setProjects((prev) => mergeProjects(prev, [added], 'start'));
    setViewMode('detail');
    navigate(`/projects/${added.id}`);
  }, [navigate]);

  const handleEdit = useCallback(() => {
    setViewMode('edit');
  }, []);

  const handleSave = useCallback((saved: ProjectWithFiles) => {
    if (viewMode === 'create') {
      setProjects((prev) => mergeProjects(prev, [saved], 'start'));
    } else {
      setProjects((prev) => prev.map((p) => p.id === saved.id ? saved : p));
    }
    setActiveProject(saved);
    setViewMode('detail');
    navigate(`/projects/${saved.id}`);
  }, [viewMode, navigate]);

  const handleDelete = useCallback((id: number) => {
    setProjects((prev) => prev.filter((p) => p.id !== id));
    setActiveProject(null);
    setViewMode('detail');
    navigate('/projects', { replace: true });
  }, [navigate]);

  const handleUpdate = useCallback((updated: ProjectWithFiles) => {
    setActiveProject(updated);
    setProjects((prev) => prev.map((p) => p.id === updated.id ? updated : p));
  }, []);

  const handleCancelEdit = useCallback(() => {
    setViewMode('detail');
  }, []);

  const activeId = projectId ? parseInt(projectId, 10) : null;
  // Item 42: on a phone-width screen the list fills the page until a project (or the
  // editor) is open, then the main area does, with a way back.
  const mainOpen = !!projectId || viewMode !== 'detail';

  return (
    <AppShell>
      <div className="flex h-full">
        {/* Sidebar: project list */}
        <div
          className={`w-full md:w-72 flex-shrink-0 bg-surface-secondary border-r border-border-default overflow-y-auto flex-col ${
            mainOpen ? 'hidden md:flex' : 'flex'
          }`}
          data-testid="project-list"
        >
          <div className="px-3 py-3 border-b border-border-default">
            <div className="flex items-center justify-between mb-2">
              <h2 className="text-sm font-semibold text-text-primary">Projects</h2>
              <div className="flex items-center gap-1">
                {isAdmin && (
                  <button
                    onClick={handleAddFromGithub}
                    className="p-1 rounded hover:bg-surface-tertiary text-text-muted hover:text-text-primary transition-colors"
                    title="Add from GitHub"
                    aria-label="Add from GitHub"
                  >
                    <Github size={18} />
                  </button>
                )}
                <button
                  onClick={handleCreate}
                  className="p-1 rounded hover:bg-surface-tertiary text-text-muted hover:text-text-primary transition-colors"
                  title="New project"
                >
                  <Plus size={18} />
                </button>
              </div>
            </div>

            {/* Filters */}
            <div className="flex gap-1.5">
              <div className="flex-1 relative">
                <Tag size={12} className="absolute left-2 top-1/2 -translate-y-1/2 text-text-muted" />
                <input
                  type="text"
                  value={tagFilter}
                  onChange={(e) => setTagFilter(e.target.value)}
                  placeholder="Filter by tag"
                  className="w-full pl-6 pr-2 py-1 bg-surface-primary border border-border-default rounded text-xs text-text-primary focus:outline-none focus:ring-1 focus:ring-accent"
                />
              </div>
              <button
                onClick={() => setFeaturedOnly(!featuredOnly)}
                className={`p-1 rounded border transition-colors ${
                  featuredOnly
                    ? 'border-warning/50 text-warning bg-warning/10'
                    : 'border-border-default text-text-muted hover:text-text-primary'
                }`}
                title="Featured only"
              >
                <Star size={14} />
              </button>
            </div>
          </div>

          <div className="flex-1 overflow-y-auto">
            {loading ? (
              <div className="p-4 text-sm text-text-muted" role="status">Loading projects…</div>
            ) : listError ? (
              <ErrorState title="Couldn't load projects" description={listError} onRetry={() => void loadProjects()} />
            ) : projects.length === 0 ? (
              <div className="p-4 text-sm text-text-muted">
                {tagFilter || featuredOnly ? 'No projects match this filter' : 'No projects yet'}
              </div>
            ) : (
              <>
                <div className="divide-y divide-border-subtle" data-testid="project-rows">
                  {projects.map((proj) => (
                    <ProjectCard
                      key={proj.id}
                      project={proj}
                      isActive={activeId === proj.id}
                      onClick={handleSelect}
                      shade={shades[coverKey(proj)]}
                    />
                  ))}
                </div>
                {hasMore && (
                  <button
                    onClick={() => { if (!loadingMore) void loadProjects(nextCursor); }}
                    disabled={loadingMore}
                    className="w-full py-2 text-xs text-accent hover:text-accent/80 transition-colors disabled:opacity-50"
                  >
                    {loadingMore ? 'Loading…' : 'Load more'}
                  </button>
                )}
              </>
            )}
          </div>
        </div>

        {/* Main area */}
        <div className={`flex-1 flex-col min-w-0 ${mainOpen ? 'flex' : 'hidden md:flex'}`}>
          {mainOpen && (
            <button
              onClick={() => {
                setViewMode('detail');
                navigate('/projects');
              }}
              className="md:hidden flex items-center gap-1 px-4 pt-3 text-sm text-text-muted hover:text-text-primary"
            >
              <ArrowLeft size={16} /> Projects
            </button>
          )}
          {viewMode === 'github' && isAdmin ? (
            <AddFromGithub onAdded={handleGithubAdded} onCancel={handleCancelEdit} />
          ) : viewMode === 'create' ? (
            <ProjectEditor onSave={handleSave} onCancel={handleCancelEdit} />
          ) : viewMode === 'edit' && activeProject ? (
            <ProjectEditor project={activeProject} onSave={handleSave} onCancel={handleCancelEdit} />
          ) : activeProject && String(activeProject.id) === projectId ? (
            <ProjectDetailPage
              project={activeProject}
              onEdit={handleEdit}
              onDelete={handleDelete}
              onUpdate={handleUpdate}
              shade={shades[coverKey(activeProject)]}
              onRepick={(sh) => setShade(coverKey(activeProject), sh)}
            />
          ) : projectId && projectError ? (
            <ErrorState
              title="Couldn't open this project"
              description={projectError}
              action={
                <button onClick={() => navigate('/projects')} className="text-sm text-accent hover:underline">
                  Back to projects
                </button>
              }
            />
          ) : projectId ? (
            <div className="flex-1 flex items-center justify-center text-text-muted" role="status">Loading project…</div>
          ) : (
            <Showcase projects={projects} onOpen={handleSelect} isAdmin={isAdmin} />
          )}
        </div>
      </div>
    </AppShell>
  );
}
