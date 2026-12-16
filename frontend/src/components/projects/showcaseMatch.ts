import type { Project } from '@forge/sdk';

/** The repo name at the end of a GitHub URL, lower case, or null. */
export function repoNameOf(githubUrl: string | null | undefined): string | null {
  if (!githubUrl) return null;
  const m = /github\.com\/[^/\s]+\/([^/\s?#]+)/i.exec(githubUrl);
  if (!m) return null;
  return m[1].replace(/\.git$/i, '').toLowerCase();
}

/** The loaded Forge project whose GitHub repo is `repo` (any case), if there is one. */
export function matchShowcaseProject(projects: Project[], repo: string): Project | undefined {
  const want = repo.toLowerCase();
  return projects.find((p) => repoNameOf(p.github_url) === want);
}
