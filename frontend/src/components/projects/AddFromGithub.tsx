import { useState } from 'react';
import type { FormEvent } from 'react';
import { Github, Lock, Globe, X } from 'lucide-react';
import { ConflictError, NotFoundError, errorMessage, githubImportApi } from '@forge/sdk';
import type { GithubRepoCandidate, Project } from '@forge/sdk';
import { Button } from '../ui/Button.tsx';

interface AddFromGithubProps {
  onAdded: (project: Project) => void;
  onCancel: () => void;
}

const inputClass =
  'flex-1 px-3 py-2 bg-surface-secondary border border-border-default rounded text-text-primary text-sm focus:outline-none focus:ring-1 focus:ring-accent';

function lastPush(iso: string | null): string {
  if (!iso) return 'never pushed';
  const d = new Date(iso);
  if (isNaN(d.getTime())) return 'never pushed';
  return `last push ${d.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' })}`;
}

/**
 * Admin only (F-21). Type one repo name, see that repo, press Add. Forge shows
 * no list of repos, no suggestions and no count (AC-79); nothing is created
 * until Add is pressed, and one press adds one project (AC-80).
 */
export function AddFromGithub({ onAdded, onCancel }: AddFromGithubProps) {
  const [name, setName] = useState('');
  const [preview, setPreview] = useState<GithubRepoCandidate | null>(null);
  const [looking, setLooking] = useState(false);
  const [adding, setAdding] = useState(false);
  const [error, setError] = useState('');
  // Item 28: the server asks GitHub in the background; say so while it does.
  const [progress, setProgress] = useState('');

  const handleLookup = async (e: FormEvent) => {
    e.preventDefault();
    const typed = name.trim();
    if (!typed || looking) return;
    setLooking(true);
    setError('');
    setPreview(null);
    try {
      setPreview(await githubImportApi.lookup(typed, () => setProgress('Asking GitHub…')));
    } catch (err) {
      // The server's message says what failed and, for GitHub or token
      // problems, names the token setting (AC-85).
      setError(err instanceof NotFoundError ? `Not found. ${err.message}` : errorMessage(err, 'Lookup failed'));
    } finally {
      setLooking(false);
      setProgress('');
    }
  };

  const handleAdd = async () => {
    if (!preview || preview.alreadyImported || adding) return;
    setAdding(true);
    setError('');
    try {
      const project = await githubImportApi.add(preview.fullName, () => setProgress('Fetching the repo from GitHub…'));
      setProgress('');
      onAdded(project);
    } catch (err) {
      if (err instanceof ConflictError) {
        setPreview({ ...preview, alreadyImported: true });
      }
      setProgress('');
      setError(errorMessage(err, 'Add failed'));
      setAdding(false);
    }
  };

  return (
    <div className="flex-1 overflow-y-auto p-6">
      <div className="max-w-2xl mx-auto">
        <div className="flex items-center justify-between mb-6">
          <h2 className="text-lg font-semibold text-text-primary">Add from GitHub</h2>
          <button
            onClick={onCancel}
            className="p-1 rounded hover:bg-surface-tertiary text-text-muted"
            aria-label="Close"
          >
            <X size={20} />
          </button>
        </div>

        <form onSubmit={handleLookup} className="space-y-2">
          <label htmlFor="github-repo-name" className="block text-sm font-medium text-text-secondary">
            Repo name
          </label>
          <div className="flex gap-2">
            <input
              id="github-repo-name"
              type="text"
              value={name}
              onChange={(e) => {
                setName(e.target.value);
                setPreview(null);
                setError('');
              }}
              placeholder="name or owner/name"
              autoComplete="off"
              spellCheck={false}
              className={inputClass}
            />
            <Button type="submit" disabled={!name.trim()} loading={looking} className="text-sm">
              Look up
            </Button>
          </div>
        </form>

        {progress && (
          <p role="status" className="mt-3 text-sm text-text-muted">
            {progress}
          </p>
        )}

        {error && (
          <div role="alert" className="mt-4 p-3 bg-error/10 border border-error/30 rounded text-sm text-error">
            {error}
          </div>
        )}

        {preview && (
          <div className="mt-4 p-4 bg-surface-secondary border border-border-default rounded" data-testid="github-preview">
            <div className="flex items-center gap-2">
              <Github size={16} className="text-text-muted" />
              <a
                href={preview.htmlUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="text-sm font-semibold text-text-primary hover:text-accent"
              >
                {preview.fullName}
              </a>
              <span className="inline-flex items-center gap-1 text-xs text-text-muted">
                {preview.isPrivate ? <Lock size={12} /> : <Globe size={12} />}
                {preview.isPrivate ? 'Private' : 'Public'}
              </span>
            </div>
            <p className="mt-2 text-sm text-text-secondary">{preview.description ?? 'No description'}</p>
            <p className="mt-1 text-xs text-text-muted">{lastPush(preview.pushedAt)}</p>
            <div className="mt-4 flex items-center gap-3">
              {preview.alreadyImported ? (
                <span className="text-sm text-text-muted">Already added to Forge.</span>
              ) : (
                <Button onClick={handleAdd} loading={adding} className="text-sm">
                  Add
                </Button>
              )}
              <span className="text-xs text-text-muted">Added as a private project; nothing is made public.</span>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
