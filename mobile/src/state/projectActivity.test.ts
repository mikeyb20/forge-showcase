import { describe, expect, test } from 'vitest';
import type { ProjectActivity } from '@forge/sdk';
import { projectActivityView } from './projectActivity.ts';

const now = new Date('2026-12-10T12:00:00');

function activity(over: Partial<ProjectActivity> = {}): ProjectActivity {
  return {
    repo: 'mikeyb20/forge',
    commits: [
      { sha: 'aaa1111222', message: 'Fix', date: '2026-12-10T10:00:00', author: 'mikeyb20',
        url: 'https://github.com/mikeyb20/forge/commit/aaa1111222' },
      { sha: 'bbb2222333', message: '', date: null, author: null, url: 'javascript:alert(1)' },
    ],
    commits_error: null,
    commits_stale: false,
    note: { name: 'forge', note: 'Round 2 merged', next_step: 'Projects page',
      updated_at: '2026-12-09T21:00:00', status: 'active', maturity: 'production' },
    note_error: null,
    ...over,
  };
}

describe('item 42: phone project activity', () => {
  test('note, next step, maturity and commit rows', () => {
    const v = projectActivityView(activity(), now);
    expect(v.note).toEqual({ text: 'Round 2 merged', next: 'Projects page', maturity: 'In production',
      updated: 'Yesterday' });
    expect(v.commitsMessage).toBeNull();
    expect(v.commits[0]).toEqual({ key: 'aaa1111222', title: 'Fix', subtitle: 'aaa1111 · mikeyb20 · Today',
      url: 'https://github.com/mikeyb20/forge/commit/aaa1111222' });
    // No message: the short sha; a non-http link is dropped.
    expect(v.commits[1]).toMatchObject({ title: 'bbb2222', subtitle: 'bbb2222', url: null });
  });

  test('no note, GitHub error, empty repo', () => {
    const err = projectActivityView(activity({ note: null, commits: null, commits_error: 'GitHub denied access (403)' }), now);
    expect(err.note).toBeNull();
    expect(err.commitsMessage).toBe('GitHub denied access (403)');
    const empty = projectActivityView(activity({ commits: [], note_error: 'x' }), now);
    expect(empty.commitsMessage).toBe('No commits yet.');
    expect(empty.noteError).toBeNull();  // a note was shown
    const noteErr = projectActivityView(activity({ note: null, note_error: 'Automation repo not set' }), now);
    expect(noteErr.noteError).toBe('Automation repo not set');
  });
});
