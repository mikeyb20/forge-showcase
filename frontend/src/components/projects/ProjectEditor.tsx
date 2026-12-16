import { useState, useCallback } from 'react';
import { X, Trash2 } from 'lucide-react';
import { projectsApi } from '@forge/sdk';
import { useTagNames } from '@forge/sdk-react';
import { TagInput } from '../ui/TagInput.tsx';
import { logger } from '../../utils/logger.ts';
import type { ProjectStatus, ProjectWithFiles } from '@forge/sdk';

const STATUS_OPTIONS: { value: ProjectStatus | ''; label: string }[] = [
  { value: '', label: 'None' },
  { value: 'active', label: 'Active' },
  { value: 'shipped', label: 'Shipped' },
  { value: 'paused', label: 'Paused' },
  { value: 'retired', label: 'Retired' },
];

interface ProjectEditorProps {
  project?: ProjectWithFiles | null;
  onSave: (project: ProjectWithFiles) => void;
  onCancel: () => void;
}

export function ProjectEditor({ project, onSave, onCancel }: ProjectEditorProps) {
  const [title, setTitle] = useState(project?.title ?? '');
  const [descriptionMd, setDescriptionMd] = useState(project?.description_md ?? '');
  const [githubUrl, setGithubUrl] = useState(project?.github_url ?? '');
  const [demoUrl, setDemoUrl] = useState(project?.demo_url ?? '');
  const [isPublic, setIsPublic] = useState(project?.is_public ?? false);
  const [area, setArea] = useState(project?.area ?? '');
  const [status, setStatus] = useState<ProjectStatus | ''>(project?.status ?? '');
  const [sortOrder, setSortOrder] = useState(String(project?.sort_order ?? 0));
  const tagNames = useTagNames();
  const [tags, setTags] = useState<string[]>(project?.tags ?? []);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  const handleSubmit = useCallback(async (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim()) {
      setError('Title is required');
      return;
    }

    setSaving(true);
    setError('');

    try {
      const data = {
        title: title.trim(),
        description_md: descriptionMd || undefined,
        tags,
        github_url: githubUrl || undefined,
        demo_url: demoUrl || undefined,
        is_public: isPublic,
        area: area.trim(),
        status,
        sort_order: Number.parseInt(sortOrder, 10) || 0,
      };

      let result: ProjectWithFiles;
      if (project) {
        result = await projectsApi.update(project.id, data);
      } else {
        const created = await projectsApi.create(data);
        result = { ...created, files: [] };
      }
      onSave(result);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to save project';
      setError(msg);
      logger.warn('ui', 'Failed to save project', err);
    } finally {
      setSaving(false);
    }
  }, [title, descriptionMd, githubUrl, demoUrl, isPublic, area, status, sortOrder, tags, project, onSave]);

  return (
    <div className="flex-1 overflow-y-auto p-6">
      <div className="max-w-2xl mx-auto">
        <div className="flex items-center justify-between mb-6">
          <h2 className="text-lg font-semibold text-text-primary">
            {project ? 'Edit Project' : 'New Project'}
          </h2>
          <button onClick={onCancel} className="p-1 rounded hover:bg-surface-tertiary text-text-muted">
            <X size={20} />
          </button>
        </div>

        {error && (
          <div className="mb-4 p-3 bg-error/10 border border-error/30 rounded text-sm text-error">
            {error}
          </div>
        )}

        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label className="block text-sm font-medium text-text-secondary mb-1">Title</label>
            <input
              type="text"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              maxLength={255}
              className="w-full px-3 py-2 bg-surface-secondary border border-border-default rounded text-text-primary text-sm focus:outline-none focus:ring-1 focus:ring-accent"
              placeholder="Project title"
            />
          </div>

          <div>
            <label className="block text-sm font-medium text-text-secondary mb-1">Description (Markdown)</label>
            <textarea
              value={descriptionMd}
              onChange={(e) => setDescriptionMd(e.target.value)}
              rows={8}
              className="w-full px-3 py-2 bg-surface-secondary border border-border-default rounded text-text-primary text-sm font-mono focus:outline-none focus:ring-1 focus:ring-accent resize-y"
              placeholder="# Project Description&#10;&#10;Write your description in markdown..."
            />
          </div>

          <TagInput id="project-tags" tags={tags} onChange={setTags} known={tagNames.names} />

          <div className="grid grid-cols-2 gap-4">
            <div>
              <label className="block text-sm font-medium text-text-secondary mb-1">GitHub URL</label>
              <input
                type="url"
                value={githubUrl}
                onChange={(e) => setGithubUrl(e.target.value)}
                className="w-full px-3 py-2 bg-surface-secondary border border-border-default rounded text-text-primary text-sm focus:outline-none focus:ring-1 focus:ring-accent"
                placeholder="https://github.com/..."
              />
            </div>
            <div>
              <label className="block text-sm font-medium text-text-secondary mb-1">Demo URL</label>
              <input
                type="url"
                value={demoUrl}
                onChange={(e) => setDemoUrl(e.target.value)}
                className="w-full px-3 py-2 bg-surface-secondary border border-border-default rounded text-text-primary text-sm focus:outline-none focus:ring-1 focus:ring-accent"
                placeholder="https://example.com"
              />
            </div>
          </div>

          <div className="grid grid-cols-3 gap-4">
            <div>
              <label htmlFor="project_area" className="block text-sm font-medium text-text-secondary mb-1">Showcase area</label>
              <input
                id="project_area"
                type="text"
                value={area}
                onChange={(e) => setArea(e.target.value)}
                maxLength={64}
                className="w-full px-3 py-2 bg-surface-secondary border border-border-default rounded text-text-primary text-sm focus:outline-none focus:ring-1 focus:ring-accent"
                placeholder="e.g. Games"
              />
            </div>
            <div>
              <label htmlFor="project_status" className="block text-sm font-medium text-text-secondary mb-1">Status</label>
              <select
                id="project_status"
                value={status}
                onChange={(e) => setStatus(e.target.value as ProjectStatus | '')}
                className="w-full px-3 py-2 bg-surface-secondary border border-border-default rounded text-text-primary text-sm focus:outline-none focus:ring-1 focus:ring-accent"
              >
                {STATUS_OPTIONS.map((o) => (
                  <option key={o.value} value={o.value}>{o.label}</option>
                ))}
              </select>
            </div>
            <div>
              <label htmlFor="project_sort" className="block text-sm font-medium text-text-secondary mb-1">Sort order</label>
              <input
                id="project_sort"
                type="number"
                step={1}
                value={sortOrder}
                onChange={(e) => setSortOrder(e.target.value)}
                className="w-full px-3 py-2 bg-surface-secondary border border-border-default rounded text-text-primary text-sm focus:outline-none focus:ring-1 focus:ring-accent"
              />
            </div>
          </div>

          <div className="flex items-center gap-2">
            <input
              type="checkbox"
              id="is_public"
              checked={isPublic}
              onChange={(e) => setIsPublic(e.target.checked)}
              className="rounded border-border-default"
            />
            <label htmlFor="is_public" className="text-sm text-text-secondary">
              Public project (visible to all users)
            </label>
          </div>

          {/* File attachments (edit mode only) */}
          {project && project.files.length > 0 && (
            <div>
              <label className="block text-sm font-medium text-text-secondary mb-1">Attached Files</label>
              <div className="space-y-1">
                {project.files.map((f) => (
                  <div key={f.id} className="flex items-center justify-between px-3 py-2 bg-surface-secondary rounded text-sm">
                    <span className="text-text-primary truncate">{f.filename}</span>
                    <button
                      type="button"
                      onClick={async () => {
                        try {
                          await projectsApi.detachFile(project.id, f.file_id);
                          const updated = await projectsApi.get(project.id);
                          onSave(updated);
                        } catch (err) {
                          logger.warn('ui', 'Failed to detach file', err);
                        }
                      }}
                      className="text-text-muted hover:text-error shrink-0 ml-2"
                    >
                      <Trash2 size={14} />
                    </button>
                  </div>
                ))}
              </div>
            </div>
          )}

          <div className="flex justify-end gap-3 pt-4 border-t border-border-default">
            <button
              type="button"
              onClick={onCancel}
              className="px-4 py-2 text-sm text-text-secondary hover:text-text-primary transition-colors"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={saving || !title.trim()}
              className="px-4 py-2 bg-accent text-on-accent text-sm rounded hover:bg-accent/90 disabled:opacity-50 transition-colors"
            >
              {saving ? 'Saving...' : project ? 'Update' : 'Create'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
