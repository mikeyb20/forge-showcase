import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { NotFoundError } from '@forge/sdk';
import { resetCoverShades } from '@forge/sdk-react';
import { ProjectsPage } from './ProjectsPage.tsx';
import { mergeProjects } from './mergeProjects.ts';

const auth = vi.hoisted(() => ({ role: 'admin' }));
vi.mock('../hooks/useAuth.ts', () => ({
  useAuth: () => ({ user: { id: 1, role: auth.role } }),
}));
vi.mock('../components/layout/AppShell.tsx', () => ({
  AppShell: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));

const api = vi.hoisted(() => ({ list: vi.fn(), get: vi.fn(), lookup: vi.fn(), add: vi.fn(), shades: vi.fn() }));
vi.mock('@forge/sdk', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@forge/sdk')>()),
  projectsApi: { list: api.list, get: api.get },
  coversApi: { shades: api.shades, setShade: vi.fn() },
  getApiClient: () => ({ getAccessToken: () => null }),
  githubImportApi: { lookup: api.lookup, add: api.add },
}));

function renderPage() {
  return render(
    <MemoryRouter initialEntries={['/projects']}>
      <Routes>
        <Route path="/projects" element={<ProjectsPage />} />
        <Route path="/projects/:projectId" element={<ProjectsPage />} />
      </Routes>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  Object.values(api).forEach((f) => f.mockReset());
  api.list.mockResolvedValue({ projects: [], has_more: false });
  api.shades.mockResolvedValue({});
  resetCoverShades();
});

function proj(id: number, title: string, over: Record<string, unknown> = {}) {
  return { id, owner_id: 1, title, description_md: null, cover_image_path: null, github_url: null,
    demo_url: null, status: 'active', is_featured: false, is_public: false, tags: [],
    owner_username: 'michael', created_at: '2026-12-10T00:00:00Z', updated_at: '2026-12-10T00:00:00Z', ...over };
}

describe('fix 66: compact project rows', () => {
  test('one row per project: cover tile in its saved shade, status, no owner name', async () => {
    api.list.mockResolvedValue({ projects: [proj(5, 'Forge'), proj(4, 'Poker Trainer', { status: 'paused' })], has_more: false });
    api.shades.mockResolvedValue({ '5': 2, '4': 7 });
    renderPage();
    const rows = await screen.findByTestId('project-rows');
    expect(rows.children).toHaveLength(2);
    expect(screen.queryByText('michael')).toBeNull();
    expect(screen.getByText('Paused')).toBeInTheDocument();
    // The shade fetch runs in a passive effect, which can land after the rows render.
    await waitFor(() => expect(api.shades).toHaveBeenCalledWith('project', ['4', '5']));
    await waitFor(() =>
      expect(screen.getAllByTestId('cover-tile').map((t) => t.getAttribute('data-shade'))).toEqual(
        ['teal-dark', 'copper-light'],
      ),
    );
  });

  test('a row that comes back twice (repeated Load more) shows once', () => {
    const a = proj(1, 'A');
    const b = proj(2, 'B');
    expect(mergeProjects([a, b], [b, proj(3, 'C')], 'end').map((p) => p.id)).toEqual([1, 2, 3]);
    expect(mergeProjects([a], [{ ...a, title: 'A2' }], 'start')).toEqual([{ ...a, title: 'A2' }]);
    expect(mergeProjects([], [a, a], 'end')).toHaveLength(1);
  });

  test('a project that fails to open shows an error, not Loading', async () => {
    api.get.mockRejectedValue(new NotFoundError('Project not found'));
    render(
      <MemoryRouter initialEntries={['/projects/99']}>
        <Routes>
          <Route path="/projects/:projectId" element={<ProjectsPage />} />
        </Routes>
      </MemoryRouter>,
    );
    expect(await screen.findByText("Couldn't open this project")).toBeInTheDocument();
    expect(screen.queryByText(/Loading project/)).toBeNull();
  });
});

describe('ProjectsPage Add from GitHub', () => {
  test('AC-79 admins get an Add from GitHub box with no repo list', async () => {
    auth.role = 'admin';
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: 'Add from GitHub' }));
    expect(screen.getByRole('heading', { name: 'Add from GitHub' })).toBeInTheDocument();
    expect(screen.getByLabelText('Repo name')).toBeInTheDocument();
    expect(api.lookup).not.toHaveBeenCalled();
  });

  test('AC-84 members see no Add from GitHub', async () => {
    auth.role = 'member';
    renderPage();
    await waitFor(() => expect(api.list).toHaveBeenCalled());
    expect(screen.queryByRole('button', { name: 'Add from GitHub' })).toBeNull();
  });
});

describe('item 42: phone-width layout', () => {
  test('the list shows until a project opens, then a back button returns to it', async () => {
    auth.role = 'admin';
    api.list.mockResolvedValue({
      projects: [{ id: 5, owner_id: 1, title: 'Forge', description_md: null, cover_image_path: null,
        github_url: null, demo_url: null, status: 'active', is_featured: false, is_public: false,
        tags: [], created_at: '2026-12-10T00:00:00Z', updated_at: '2026-12-10T00:00:00Z' }],
      has_more: false,
    });
    api.get.mockResolvedValue({ id: 5, owner_id: 1, title: 'Forge', description_md: null,
      cover_image_path: null, github_url: null, demo_url: null, status: 'active', is_featured: false,
      is_public: false, tags: [], created_at: '2026-12-10T00:00:00Z', updated_at: '2026-12-10T00:00:00Z',
      files: [] });
    renderPage();
    const list = screen.getByTestId('project-list');
    expect(list.className).not.toContain('hidden');
    fireEvent.click(await within(list).findByText('Forge'));
    await waitFor(() => expect(screen.getByTestId('project-list').className).toContain('hidden md:flex'));
    fireEvent.click(screen.getByRole('button', { name: 'Projects' }));
    await waitFor(() => expect(screen.getByTestId('project-list').className).not.toContain('hidden'));
  });
});

describe('showcase on the Projects page', () => {
  test('with no project open the main area shows the showcase', async () => {
    renderPage();
    expect(await screen.findByTestId('showcase')).toBeInTheDocument();
    expect(screen.getAllByRole('article')).toHaveLength(3);
  });
});
