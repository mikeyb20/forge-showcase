import { getApiClient } from '../configure.ts';
import { retryWhilePending } from './pending.ts';
import type { Pending } from './pending.ts';
import type { Project } from '../types/project.ts';

/**
 * One GitHub repo, named by an admin, as Add from GitHub previews it (F-21).
 * Forge never lists repos (D-51): this is always the single repo that was typed.
 */
export interface GithubRepoCandidate {
  /** "owner/name" as GitHub spells it; pass it to `githubImportApi.add`. */
  fullName: string;
  name: string;
  description: string | null;
  isPrivate: boolean;
  /** RFC 3339 time of the last push, or null when never pushed. */
  pushedAt: string | null;
  htmlUrl: string;
  /** True when a Forge project already links to this repo (AC-82). */
  alreadyImported: boolean;
}

interface RawRepoCandidate {
  full_name?: string;
  name?: string;
  description?: string | null;
  private?: boolean;
  pushed_at?: string | null;
  html_url?: string;
  already_imported?: boolean;
}

export function mapGithubRepoCandidate(r: RawRepoCandidate): GithubRepoCandidate {
  const str = (v: unknown) => (typeof v === 'string' && v.length > 0 ? v : null);
  return {
    fullName: r.full_name ?? '',
    name: r.name ?? '',
    description: str(r.description),
    isPrivate: r.private === true,
    pushedAt: str(r.pushed_at),
    htmlUrl: r.html_url ?? '',
    alreadyImported: r.already_imported === true,
  };
}

/** GitHub is asked on the server's worker (item 28), behind any other upstream work. */
const GITHUB_RETRIES = 15;

/** Progress of a lookup or add while the server asks GitHub: "looking_up" or "fetching". */
export type GithubImportProgress = (state: string) => void;

export const githubImportApi = {
  /**
   * Admin only. Looks up the one repo named `name` (`name` or `owner/name`).
   * NotFoundError when no such repo can be read; BadGatewayError when GitHub is
   * unreachable or refuses the token (the message names the token setting).
   */
  async lookup(name: string, onProgress?: GithubImportProgress): Promise<GithubRepoCandidate> {
    const q = new URLSearchParams({ name: name.trim() });
    const path = `/api/v1/admin/github/repo?${q.toString()}`;
    return mapGithubRepoCandidate(
      await retryWhilePending(
        () => getApiClient().get<RawRepoCandidate | Pending>(path),
        GITHUB_RETRIES,
        (p) => onProgress?.(p.state ?? 'looking_up'),
      ),
    );
  },

  /**
   * Admin only. Creates exactly one private, not-featured project from the repo
   * (AC-81). ConflictError when a project already links to it (AC-82).
   */
  add(fullName: string, onProgress?: GithubImportProgress): Promise<Project> {
    return retryWhilePending(
      () => getApiClient().post<Project | Pending>('/api/v1/admin/github/repo/import', { full_name: fullName }),
      GITHUB_RETRIES,
      (p) => onProgress?.(p.state ?? 'fetching'),
    );
  },
};
