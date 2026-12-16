import { projectsApi, type Project, type ProjectListResponse } from '@forge/sdk';

/** Page size for the Projects list. */
export const PROJECT_PAGE_SIZE = 30;

/** Append a fetched page, dropping projects already loaded. Pure; keeps first-seen order. */
export function mergeProjectPages(
  existing: readonly Project[],
  incoming: readonly Project[],
): Project[] {
  const seen = new Set(existing.map((p) => p.id));
  const out = existing.slice();
  for (const p of incoming) {
    if (seen.has(p.id)) continue;
    seen.add(p.id);
    out.push(p);
  }
  return out;
}

/** Cursor for the next page, or null when the server says there are no more. */
export function nextProjectCursor(res: ProjectListResponse): string | null {
  return res.has_more && res.next_cursor ? res.next_cursor : null;
}

export interface ProjectLink {
  kind: 'github' | 'demo';
  label: string;
  url: string;
}

function httpUrl(raw: string | null | undefined): string | null {
  const url = raw?.trim();
  if (!url) return null;
  return /^https?:\/\//i.test(url) ? url : null;
}

/** The project's outbound links, skipping empty and non-http(s) values. */
export function projectLinks(p: Pick<Project, 'github_url' | 'demo_url'>): ProjectLink[] {
  const out: ProjectLink[] = [];
  const github = httpUrl(p.github_url);
  if (github) out.push({ kind: 'github', label: 'GitHub', url: github });
  const demo = httpUrl(p.demo_url);
  if (demo) out.push({ kind: 'demo', label: 'Live site', url: demo });
  return out;
}

const STATUS_LABELS: Record<NonNullable<Project['status']>, string> = {
  active: 'Active',
  shipped: 'Shipped',
  paused: 'Paused',
  retired: 'Retired',
};

/** Human label for a project's status, or null when unset. */
export function projectStatusLabel(status: Project['status']): string | null {
  return status ? STATUS_LABELS[status] ?? null : null;
}

/** List-row subtitle: "@owner · Status · area", skipping missing parts. */
export function projectSubtitle(
  p: Pick<Project, 'owner_username' | 'status' | 'area'>,
): string {
  const parts = [
    p.owner_username ? `@${p.owner_username}` : null,
    projectStatusLabel(p.status),
    p.area?.trim() || null,
  ];
  return parts.filter((s): s is string => !!s).join(' · ');
}

/**
 * Absolute URL of a project's real cover image (fix list 70), or null when it has none and
 * the placeholder CoverTile shows. Images can't send headers, so the token goes in the query
 * (the server's /projects/:id/cover takes ?token=, as the web card does).
 */
export function projectCoverUrl(
  p: Pick<Project, 'id' | 'cover_image_path'>,
  baseUrl: string,
  token: string | null | undefined,
): string | null {
  if (!p.cover_image_path || !token) return null;
  return `${baseUrl}${projectsApi.coverUrl(p.id, token)}`;
}
