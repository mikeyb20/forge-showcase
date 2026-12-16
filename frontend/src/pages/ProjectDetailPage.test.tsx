import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, test, vi } from 'vitest';
import type { ProjectWithFiles } from '@forge/sdk';
import { ProjectDetailPage } from './ProjectDetailPage.tsx';

const who = vi.hoisted(() => ({ id: 2 }));
vi.mock('../hooks/useAuth.ts', () => ({
  useAuth: () => ({ user: { id: who.id, role: 'member' } }),
}));
const activityCalls = vi.hoisted(() => [] as { id: number; enabled: boolean }[]);
vi.mock('@forge/sdk-react', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@forge/sdk-react')>()),
  // Fix item 80: only the arcane_bastion repo has a game here.
  useGameForProject: (url: string | null) =>
    url?.endsWith('/arcane_bastion') ? { slug: 'arcane_bastion', title: 'Arcane Bastion' } : null,
  useProjectActivity: (id: number, enabled: boolean) => {
    activityCalls.push({ id, enabled });
    return { activity: null, loading: false, error: null, id, enabled };
  },
}));
vi.mock('../components/projects/ProjectActivityPanel.tsx', () => ({
  ProjectStatusCards: ({ state }: { state: { id: number } }) => <div>where it's at for {state.id}</div>,
  ProjectCommits: ({ state }: { state: { id: number } }) => <div>activity for {state.id}</div>,
}));
vi.mock('../components/projects/LinkedNotes.tsx', () => ({
  LinkedNotes: ({ projectId }: { projectId: number }) => <div>linked notes for {projectId}</div>,
}));

function project(description_md: string | null): ProjectWithFiles {
  return {
    id: 1,
    owner_id: 1,
    title: 'Forge',
    description_md,
    cover_image_path: null,
    github_url: null,
    demo_url: null,
    is_featured: false,
    is_public: true,
    tags: [],
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
    files: [],
  };
}

function renderPage(description_md: string | null) {
  return render(
    <ProjectDetailPage
      project={project(description_md)}
      onEdit={() => {}}
      onDelete={() => {}}
      onUpdate={() => {}}
    />,
  );
}

describe('ProjectDetailPage description', () => {
  test('renders the description as Markdown', () => {
    renderPage('## Goals\n\nA **custom** server.\n\n- fast\n- small');
    expect(screen.getByRole('heading', { level: 2, name: 'Goals' })).toBeInTheDocument();
    expect(screen.getByText('custom').tagName).toBe('STRONG');
    expect(screen.getAllByRole('listitem').map((li) => li.textContent)).toEqual(['fast', 'small']);
    expect(screen.queryByText(/##|\*\*/)).not.toBeInTheDocument();
  });

  test('sanitizes HTML in the description', () => {
    const { container } = renderPage('Hi <script>alert(1)</script><img src=x onerror="alert(1)">');
    expect(container.querySelector('script')).toBeNull();
    expect(container.querySelector('[onerror]')).toBeNull();
  });

  test('renders no description block when there is none', () => {
    const { container } = renderPage(null);
    expect(container.querySelector('.prose')).toBeNull();
  });
});

describe('ProjectDetailPage links', () => {
  test('hides non-http(s) links saved before the server check', () => {
    const p = { ...project(null), github_url: 'javascript:alert(1)', demo_url: 'data:text/html,x' };
    const { container } = render(
      <ProjectDetailPage project={p} onEdit={() => {}} onDelete={() => {}} onUpdate={() => {}} />,
    );
    expect(container.querySelector('a[href^="javascript:"], a[href^="data:"]')).toBeNull();
    expect(screen.queryByText('Live Demo')).not.toBeInTheDocument();
    expect(screen.queryByText('GitHub')).not.toBeInTheDocument();
  });

  test('shows http(s) links', () => {
    const p = { ...project(null), github_url: 'https://github.com/o/r', demo_url: 'https://demo.example' };
    render(<ProjectDetailPage project={p} onEdit={() => {}} onDelete={() => {}} onUpdate={() => {}} />);
    expect(screen.getByText('Live Demo').closest('a')).toHaveAttribute('href', 'https://demo.example');
    expect(screen.getByText('GitHub').closest('a')).toHaveAttribute('href', 'https://github.com/o/r');
  });
});

describe('ProjectDetailPage linked notes (AC-16)', () => {
  test('only the signed-in owner sees the linked notes', () => {
    who.id = 2;
    const { unmount } = renderPage(null);
    expect(screen.queryByText(/linked notes for/)).toBeNull();
    unmount();
    who.id = 1;
    renderPage(null);
    expect(screen.getByText('linked notes for 1')).toBeTruthy();
    who.id = 2;
  });
});

describe('item 42: status and where it is at', () => {
  function renderWith(over: Partial<ProjectWithFiles>) {
    return render(
      <ProjectDetailPage
        project={{ ...project(null), ...over }}
        onEdit={() => {}}
        onDelete={() => {}}
        onUpdate={() => {}}
      />,
    );
  }

  test('shows the status badge, and none when the project has no status', () => {
    who.id = 2;
    const { unmount } = renderWith({ status: 'active' });
    expect(screen.getByTestId('project-status')).toHaveTextContent('Active');
    unmount();
    renderWith({ status: null });
    expect(screen.queryByTestId('project-status')).toBeNull();
  });

  test('the owner of a GitHub-linked project gets the activity panel; others and unlinked do not', () => {
    who.id = 1;
    const { unmount } = renderWith({ github_url: 'https://github.com/mikeyb20/forge' });
    expect(screen.getByText('activity for 1')).toBeInTheDocument();
    unmount();
    const second = renderWith({ github_url: null });
    expect(screen.queryByText('activity for 1')).toBeNull();
    second.unmount();
    who.id = 2;
    renderWith({ github_url: 'https://github.com/mikeyb20/forge' });
    expect(screen.queryByText('activity for 1')).toBeNull();
  });
});

describe('fix 66: banner and where it is at', () => {
  test('a project without a cover gets the hat-art banner; the status cards sit above the tabs', () => {
    who.id = 1;
    render(
      <ProjectDetailPage
        project={{ ...project(null), github_url: 'https://github.com/mikeyb20/forge' }}
        onEdit={() => {}}
        onDelete={() => {}}
        onUpdate={() => {}}
      />,
    );
    const banner = screen.getAllByTestId('cover-tile')[0]!;
    expect(banner.className).not.toContain('aspect-square');
    expect(screen.getByTestId('cover-initials').textContent).toBe('F');
    const cards = screen.getByText("where it's at for 1");
    const tab = screen.getByRole('button', { name: 'README' });
    // DOCUMENT_POSITION_FOLLOWING: the tab comes after the cards.
    expect(cards.compareDocumentPosition(tab) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // Delete moved into the ⋯ menu.
    expect(screen.queryByTitle('Delete')).toBeNull();
    expect(screen.getByRole('button', { name: 'Project actions' })).toBeInTheDocument();
    who.id = 2;
  });
});

describe('ProjectDetailPage Play button (fix item 80)', () => {
  test('a project whose repo has a game links to its Play page; others have none', () => {
    const withGame = { ...project(null), id: 3, github_url: 'https://github.com/mikeyb20/arcane_bastion' };
    const { unmount } = render(
      <MemoryRouter>
        <ProjectDetailPage project={withGame} onEdit={() => {}} onDelete={() => {}} onUpdate={() => {}} />
      </MemoryRouter>,
    );
    const play = screen.getByTestId('project-play');
    expect(play).toHaveTextContent('Play Arcane Bastion');
    expect(play.getAttribute('href')).toBe('/projects/3/play');
    unmount();
    renderPage(null);
    expect(screen.queryByTestId('project-play')).toBeNull();
  });
});
