import { getApiClient } from '../configure.ts';
import { retryWhilePending } from './pending.ts';
import type { Pending } from './pending.ts';
import type { Project, ProjectWithFiles, ProjectListResponse, ProjectFile, ProjectStatus, ProjectActivity } from '../types/project.ts';

/** GitHub is asked on the server's worker; give it as long as Add from GitHub gets. */
export const PROJECT_ACTIVITY_RETRIES = 15;

export interface ProjectReadme {
  markdown: string;
  cached: boolean;
  /** An expired copy, shown while the server fetches a new one (fix list 32). */
  stale?: boolean;
}

export interface ProjectRepoStats {
  stars: number;
  language: string;
  description: string;
  cached: boolean;
  stale?: boolean;
}

export interface ProjectListParams {
  limit?: number;
  cursor?: string;
  tag?: string;
  owner_id?: number;
  featured?: boolean;
}

export const projectsApi = {
  list(params: ProjectListParams = {}): Promise<ProjectListResponse> {
    const q = new URLSearchParams();
    if (params.limit) q.set('limit', String(params.limit));
    if (params.cursor) q.set('cursor', params.cursor);
    if (params.tag) q.set('tag', params.tag);
    if (params.owner_id) q.set('owner_id', String(params.owner_id));
    if (params.featured) q.set('featured', 'true');
    const qs = q.toString();
    return getApiClient().get(`/api/v1/projects${qs ? `?${qs}` : ''}`);
  },

  get(id: number): Promise<ProjectWithFiles> {
    return getApiClient().get(`/api/v1/projects/${id}`);
  },

  create(data: {
    title: string;
    description_md?: string;
    tags?: string[];
    github_url?: string;
    demo_url?: string;
    is_public?: boolean;
    /** Empty string clears. */
    area?: string;
    /** Empty string clears. */
    status?: ProjectStatus | '';
    sort_order?: number;
  }): Promise<Project> {
    return getApiClient().post('/api/v1/projects', data);
  },

  update(id: number, data: {
    title?: string;
    description_md?: string;
    tags?: string[];
    github_url?: string;
    demo_url?: string;
    is_public?: boolean;
    /** Empty string clears. */
    area?: string;
    /** Empty string clears. */
    status?: ProjectStatus | '';
    sort_order?: number;
  }): Promise<ProjectWithFiles> {
    return getApiClient().put(`/api/v1/projects/${id}`, data);
  },

  remove(id: number): Promise<void> {
    return getApiClient().del(`/api/v1/projects/${id}`);
  },

  attachFile(projectId: number, fileId: number, fileType: string, displayOrder = 0): Promise<ProjectFile> {
    return getApiClient().post(`/api/v1/projects/${projectId}/files`, {
      file_id: fileId,
      file_type: fileType,
      display_order: displayOrder,
    });
  },

  detachFile(projectId: number, fileId: number): Promise<void> {
    return getApiClient().del(`/api/v1/projects/${projectId}/files/${fileId}`);
  },

  setCover(projectId: number, fileId: number): Promise<ProjectWithFiles> {
    return getApiClient().put(`/api/v1/projects/${projectId}/cover`, { file_id: fileId });
  },

  toggleFeatured(projectId: number): Promise<Project> {
    return getApiClient().put(`/api/v1/projects/${projectId}/featured`);
  },

  coverUrl(projectId: number, token: string): string {
    return `/api/v1/projects/${projectId}/cover?token=${encodeURIComponent(token)}`;
  },

  /**
   * Fix list 32: the server asks GitHub on its worker. A first look answers 202 pending and
   * this asks again (`onPending` sees each wait); `stale` marks an expired copy served
   * while the server refreshes it.
   */
  getReadme(id: number, onPending?: (p: Pending) => void): Promise<ProjectReadme> {
    return retryWhilePending(
      () => getApiClient().get<ProjectReadme | Pending>(`/api/v1/projects/${id}/readme`),
      PROJECT_ACTIVITY_RETRIES,
      onPending,
    );
  },

  getRepoStats(id: number, onPending?: (p: Pending) => void): Promise<ProjectRepoStats> {
    return retryWhilePending(
      () => getApiClient().get<ProjectRepoStats | Pending>(`/api/v1/projects/${id}/github-stats`),
      PROJECT_ACTIVITY_RETRIES,
      onPending,
    );
  },

  /** Item 42: recent commits + the automation note. Owner only (403 otherwise). */
  getActivity(id: number): Promise<ProjectActivity> {
    return retryWhilePending(
      () => getApiClient().get<ProjectActivity | Pending>(`/api/v1/projects/${id}/activity`),
      PROJECT_ACTIVITY_RETRIES,
    );
  },
};
