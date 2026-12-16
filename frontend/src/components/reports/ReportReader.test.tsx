import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, test } from 'vitest';
import type { Note } from '@forge/sdk';
import { ReportReader } from './ReportReader.tsx';


function report(id: number, over: Partial<Note> = {}): Note {
  return {
    id, ownerId: 1, title: 'Daily Brief — Tuesday, December 8, 2026',
    bodyMd: '# Daily Brief — Tuesday, December 8, 2026\n\n## Projects\n\n- **forge** building\n\n[source](https://example.com)',
    kind: 'report', state: 'filed', url: null, source: 'automation:brief', projectId: null, tags: [],
    createdAt: '2026-12-08T05:00:00Z', updatedAt: '2026-12-08T05:00:00Z', ...over,
  };
}

describe('ReportReader (F-16)', () => {
  test('AC-53: kind, date, title once, headings, reading layout, external links', async () => {
    const { container } = render(
      <MemoryRouter>
        <ReportReader note={report(3)} />
      </MemoryRouter>,
    );
    expect(screen.getByText('Daily brief')).toBeTruthy();
    expect(screen.getByText('Tuesday, December 8, 2026')).toBeTruthy();
    expect(screen.getAllByText('Daily Brief — Tuesday, December 8, 2026')).toHaveLength(1);
    expect(screen.getByRole('heading', { level: 2, name: 'Projects' })).toBeTruthy();
    expect(container.querySelector('.md.md-reading')).not.toBeNull();
    expect(screen.getByText('source').getAttribute('target')).toBe('_blank');
  });

  test('a toolbar replaces the kind and date line (fix list 22)', () => {
    render(
      <MemoryRouter>
        <ReportReader note={report(3)} toolbar={<p>picker here</p>} />
      </MemoryRouter>,
    );
    expect(screen.getByText('picker here')).toBeTruthy();
    expect(screen.queryByText('Tuesday, December 8, 2026')).toBeNull();
  });

  test('AC-54: script in a report does not run or render', () => {
    const { container } = render(
      <MemoryRouter>
        <ReportReader note={report(3, { bodyMd: '<script>window.pwned=1</script>\n\n<iframe src="x"></iframe> ok' })} />
      </MemoryRouter>,
    );
    expect(container.querySelector('script')).toBeNull();
    expect(container.querySelector('iframe')).toBeNull();
    expect((window as unknown as { pwned?: number }).pwned).toBeUndefined();
  });
});
