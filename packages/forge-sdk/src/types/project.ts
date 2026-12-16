/** Lifecycle status shown on the public showcase. */
export type ProjectStatus = 'active' | 'shipped' | 'paused' | 'retired';

export interface Project {
  id: number;
  owner_id: number;
  title: string;
  description_md: string | null;
  cover_image_path: string | null;
  github_url: string | null;
  demo_url: string | null;
  /** Showcase grouping (free text, max 64 chars). */
  area?: string | null;
  status?: ProjectStatus | null;
  /** Ascending order on the public showcase. */
  sort_order?: number;
  is_featured: boolean;
  is_public: boolean;
  tags: string[];
  owner_username?: string;
  created_at: string;
  updated_at: string;
}

export interface ProjectWithFiles extends Project {
  files: ProjectFile[];
}

export interface ProjectFile {
  id: number;
  file_id: number;
  file_type: string;
  display_order: number;
  filename: string;
  mime_type: string;
  size_bytes: number;
}

export interface ProjectListResponse {
  projects: Project[];
  has_more: boolean;
  next_cursor?: string;
}

/** One commit on the project's GitHub repo (fix-list item 42). */
export interface ProjectCommit {
  sha: string;
  /** First line of the commit message. */
  message: string;
  date: string | null;
  author: string | null;
  /** https://github.com/owner/name/commit/sha */
  url: string;
}

/** The automation repo's note for this repo (state/project-notes.json). */
export interface ProjectNote {
  name: string;
  note: string;
  next_step: string;
  /** ISO time of the note, or ''. */
  updated_at: string;
  status: string;
  maturity: string | null;
}

/** GET /api/v1/projects/:id/activity: the owner's "Where it's at" (item 42). */
export interface ProjectActivity {
  /** "owner/name", or null when the project has no GitHub link. */
  repo: string | null;
  /** Newest first; null when there is no link or GitHub failed. */
  commits: ProjectCommit[] | null;
  commits_error: string | null;
  /** True while an older copy is shown and a refresh runs. */
  commits_stale: boolean;
  /** Only for the automation owner; null when the repo has no note. */
  note: ProjectNote | null;
  note_error: string | null;
}
