import { describe, expect, it } from 'vitest';
import type { Project } from '@forge/sdk';
import {
  projectCoverUrl,
  mergeProjectPages,
  nextProjectCursor,
  projectLinks,
  projectStatusLabel,
  projectSubtitle,
} from './projectList.ts';

function project(id: number, over: Partial<Project> = {}): Project {
  return {
    id,
    owner_id: 1,
    title: `P${id}`,
    description_md: null,
    cover_image_path: null,
    github_url: null,
    demo_url: null,
    is_featured: false,
    is_public: true,
    tags: [],
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
    ...over,
  };
}

describe('mergeProjectPages', () => {
  it('appends new projects and drops duplicates', () => {
    const merged = mergeProjectPages([project(1), project(2)], [project(2), project(3)]);
    expect(merged.map((p) => p.id)).toEqual([1, 2, 3]);
  });
  it('starts a fresh list from an empty one', () => {
    expect(mergeProjectPages([], [project(5)]).map((p) => p.id)).toEqual([5]);
  });
});

describe('nextProjectCursor', () => {
  it('returns the cursor only while has_more', () => {
    expect(nextProjectCursor({ projects: [], has_more: true, next_cursor: 'abc' })).toBe('abc');
    expect(nextProjectCursor({ projects: [], has_more: false, next_cursor: 'abc' })).toBeNull();
    expect(nextProjectCursor({ projects: [], has_more: true })).toBeNull();
  });
});

describe('projectLinks', () => {
  it('lists GitHub then live site', () => {
    expect(
      projectLinks({ github_url: 'https://github.com/a/b', demo_url: 'https://b.dev' }),
    ).toEqual([
      { kind: 'github', label: 'GitHub', url: 'https://github.com/a/b' },
      { kind: 'demo', label: 'Live site', url: 'https://b.dev' },
    ]);
  });
  it('skips empty and non-http links', () => {
    expect(projectLinks({ github_url: '  ', demo_url: null })).toEqual([]);
    expect(projectLinks({ github_url: 'javascript:alert(1)', demo_url: 'ftp://x' })).toEqual([]);
  });
});

describe('projectSubtitle', () => {
  it('joins owner, status and area', () => {
    expect(projectSubtitle({ owner_username: 'ana', status: 'shipped', area: 'Tools' })).toBe(
      '@ana · Shipped · Tools',
    );
  });
  it('skips missing parts', () => {
    expect(projectSubtitle({ owner_username: 'ana', status: null, area: '' })).toBe('@ana');
    expect(projectSubtitle({})).toBe('');
  });
  it('labels each status', () => {
    expect(projectStatusLabel('active')).toBe('Active');
    expect(projectStatusLabel(null)).toBeNull();
    expect(projectStatusLabel(undefined)).toBeNull();
  });
});

describe('fix 70: projectCoverUrl', () => {
  it('real cover: absolute URL with the token', () => {
    expect(projectCoverUrl({ id: 4, cover_image_path: 'covers/4.jpg' }, 'https://h', 'a b')).toBe(
      'https://h/api/v1/projects/4/cover?token=a%20b',
    );
  });
  it('no cover or no token: null (the placeholder tile shows)', () => {
    expect(projectCoverUrl({ id: 4, cover_image_path: null }, 'https://h', 't')).toBeNull();
    expect(projectCoverUrl({ id: 4, cover_image_path: 'x' }, 'https://h', null)).toBeNull();
  });
});
