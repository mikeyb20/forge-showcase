import { getApiClient } from '@forge/sdk';
import type { Project } from '@forge/sdk';

/** The project's real cover, or null (the placeholder tile then shows). */
export function projectCoverUrl(project: Pick<Project, 'id' | 'cover_image_path'>): string | null {
  if (!project.cover_image_path) return null;
  const token = getApiClient().getUrlToken();
  return token
    ? `/api/v1/projects/${project.id}/cover?token=${encodeURIComponent(token)}`
    : null;
}
