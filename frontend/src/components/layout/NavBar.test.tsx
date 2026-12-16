import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, test, vi } from 'vitest';

vi.mock('../../hooks/useAuth.ts', () => ({
  useAuth: () => ({ user: { username: 'tester', displayName: 'Tester' }, logout: vi.fn() }),
}));
vi.mock('../../context/ThemeContext.tsx', () => ({
  useTheme: () => ({ theme: 'dark', setTheme: vi.fn(), resolvedTheme: 'dark' }),
}));
vi.mock('../common/AssistantPanel.tsx', () => ({ AssistantPanel: () => null }));
vi.mock('../common/NotificationBell.tsx', () => ({ NotificationBell: () => null }));
vi.mock('../common/SearchBar.tsx', () => ({ SearchBar: () => null }));

import { NavBar } from './NavBar.tsx';
import { pageTitle } from './pageTitles.ts';

function renderAt(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <NavBar onHamburgerClick={() => {}} />
    </MemoryRouter>,
  );
}

describe('NavBar (AC-68, AC-70)', () => {
  test.each([
    ['/calendar', 'Calendar'],
    ['/notes/42', 'Notes'],
    ['/settings', 'Settings'],
    ['/', 'Dashboard'],
  ])('at %s shows "Forge / %s"', (path, title) => {
    renderAt(path);
    expect(screen.getByRole('link', { name: 'Forge, home' })).toHaveTextContent('Forge');
    expect(screen.getByTestId('page-title')).toHaveTextContent(title);
  });

  test('the mark is the 40 px hat alone, no tile and no byline', () => {
    const { container } = renderAt('/calendar');
    const imgs = [...container.querySelectorAll('header img')];
    expect(imgs.map((i) => i.getAttribute('src'))).toEqual(['/brand/hat-dark.svg', '/brand/hat-light.svg']);
    expect(imgs[0].className).toContain('w-10 h-10');
    expect(container.textContent).not.toMatch(/\bby\b/);
  });

  test('the header fade and the 2 px rule come from theme tokens', () => {
    const { container } = renderAt('/calendar');
    const header = container.querySelector('header')!;
    expect(header.className).toContain('from-header-fade');
    expect(header.className).toContain('to-surface-secondary');
    expect(header.className).toContain('border-b-2');
    expect(header.className).toContain('border-header-rule');
    expect(header.getAttribute('style')).toBeNull();
  });
});

describe('fix item 55: top bar', () => {
  test('search sits in a centred middle column capped at 560 px', () => {
    const { container } = renderAt('/calendar');
    const header = container.querySelector('header')!;
    const [left, middle, right] = [...header.children];
    expect(middle.className).toContain('flex-1');
    expect(middle.className).toContain('justify-center');
    expect(middle.className).toContain('hidden md:flex');
    expect(left.contains(screen.getByTestId('page-title'))).toBe(true);
    expect(right).toBe(screen.getByTestId('navbar-actions'));
  });

  test('Assistant, bell and avatar are pinned to the far right on every width', () => {
    renderAt('/');
    const actions = screen.getByTestId('navbar-actions');
    // ml-auto pushes the group right on a phone, where the search column is hidden.
    expect(actions.className).toContain('ml-auto');
    expect(actions.className).toContain('shrink-0');
    expect(actions.contains(screen.getByRole('button', { name: 'User menu' }))).toBe(true);
    expect(actions.parentElement?.lastElementChild).toBe(actions);
  });
});

describe('pageTitle (D-38)', () => {
  test.each([
    ['/', 'Dashboard'],
    ['/activity', 'Activity'],
    ['/files/7', 'Files'],
    ['/music/3', 'Music'],
    ['/media/9', 'Media'],
    ['/chat/1', 'Chat'],
    ['/projects', 'Projects'],
    ['/calculator', 'Calculator'],
    ['/photos', 'Photos'],
    ['/calendar/5', 'Calendar'],
    ['/settings', 'Settings'],
    ['/profile', 'Profile'],
    ['/u/alice', 'Profile'],
    ['/search', 'Search'],
    ['/assistant', 'Assistant'],
    ['/assistant/c/4', 'Assistant'],
    // AC-255: the Library is a page in the shell.
    ['/library', 'Library'],
    ['/library/read/wikipedia_en_all/A/Water', 'Library'],
  ])('%s -> %s', (path, title) => {
    expect(pageTitle(path)).toBe(title);
  });

  test('a prefix only matches a whole path segment', () => {
    expect(pageTitle('/notesy')).toBe('Dashboard');
  });
});
