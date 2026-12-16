import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, test, vi } from 'vitest';
import { findBrandWord, libraryApi, type ThemeName } from '@forge/sdk';

const theme = { resolvedTheme: 'dark' as 'dark' | 'light', palette: 'm-blachford' as ThemeName, setPalette: vi.fn() };
vi.mock('../../context/ThemeContext.tsx', () => ({ useTheme: () => theme }));
const auth = {
  isLoading: false,
  isAuthenticated: false,
  login: vi.fn(),
  logout: vi.fn(),
  user: { id: 1, username: 'tester', displayName: 'Tester', role: 'admin', avatarPath: null },
};
vi.mock('../../hooks/useAuth.ts', () => ({ useAuth: () => auth }));
vi.mock('../../hooks/useChatUnread.ts', () => ({ useChatUnread: () => ({ totalUnread: 0 }) }));
// NavBar's right-hand widgets talk to the server; they carry no brand text.
vi.mock('../common/AssistantPanel.tsx', () => ({ AssistantPanel: () => null }));
vi.mock('../common/NotificationBell.tsx', () => ({ NotificationBell: () => null }));
vi.mock('../common/SearchBar.tsx', () => ({ SearchBar: () => null }));

vi.spyOn(libraryApi, 'url').mockReturnValue('/library/');

import { AboutPanel } from './AboutPanel.tsx';
import { AuthPageLayout } from '../auth/AuthPageLayout.tsx';
import { EmptyState } from '../ui/EmptyState.tsx';
import { NavBar } from '../layout/NavBar.tsx';
import { Sidebar } from '../layout/Sidebar.tsx';
import { PalettePicker } from '../common/PalettePicker.tsx';
import { LoginPage } from '../../pages/LoginPage.tsx';
import { SignupPage } from '../../pages/SignupPage.tsx';

/** Everything a user can see or a screen reader can read: text, alt, aria-label, title. */
function readableText(root: HTMLElement): string {
  const parts = [root.textContent ?? ''];
  root.querySelectorAll('[alt],[aria-label],[title]').forEach((el) => {
    for (const a of ['alt', 'aria-label', 'title']) {
      const v = el.getAttribute(a);
      if (v) parts.push(v);
    }
  });
  return parts.join(' \n ');
}

function inRouter(ui: React.ReactNode, path = '/') {
  return render(<MemoryRouter initialEntries={[path]}>{ui}</MemoryRouter>);
}

describe('AC-63: no brand words on any branded screen', () => {
  const screens: Array<[string, () => ReturnType<typeof render>]> = [
    ['Login', () => inRouter(<LoginPage />, '/login')],
    ['Signup', () => inRouter(<SignupPage />, '/signup')],
    ['NavBar', () => inRouter(<NavBar onHamburgerClick={() => {}} />, '/calendar')],
    ['Sidebar', () => inRouter(<Sidebar collapsed={false} onToggleCollapse={() => {}} mobileOpen={false} onMobileClose={() => {}} />)],
    ['About', () => render(<AboutPanel />)],
    ['PalettePicker', () => render(<PalettePicker />)],
  ];
  for (const mode of ['dark', 'light'] as const) {
    test.each(screens)(`%s (${mode})`, (_name, mount) => {
      theme.resolvedTheme = mode;
      const { container } = mount();
      expect(findBrandWord(readableText(container))).toBeNull();
      theme.resolvedTheme = 'dark';
    });
  }

  test('no emblem (ring lettering) or MB tile is rendered on those screens (AC-64, AC-66)', () => {
    const { container } = inRouter(
      <>
        <LoginPage />
        <NavBar onHamburgerClick={() => {}} />
        <AboutPanel />
      </>,
    );
    const srcs = [...container.querySelectorAll('img')].map((i) => i.getAttribute('src') ?? '');
    expect(srcs.length).toBeGreaterThan(0);
    for (const src of srcs) expect(src).not.toMatch(/emblem|favicon|apple-touch|icon-\d/);
  });
});

describe('AboutPanel (AC-67)', () => {
  test('shows the hat, "Forge", the version and what the demo shows', () => {
    const { container } = render(<AboutPanel />);
    expect(screen.getByRole('heading', { name: 'Forge' })).toBeInTheDocument();
    expect(screen.getByText(/^Version /)).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'What this demo shows' })).toBeInTheDocument();
    const srcs = [...container.querySelectorAll('img')].map((i) => i.getAttribute('src'));
    expect(srcs).toEqual(['/brand/hat-dark.svg', '/brand/hat-light.svg']);
  });
});

describe('AuthPageLayout (AC-60, AC-61)', () => {
  test('one centred card with the hat, "Forge" and the form; no split panel', () => {
    const { container } = inRouter(
      <AuthPageLayout>
        <form aria-label="sign in" />
      </AuthPageLayout>,
    );
    expect(screen.getByRole('heading', { name: 'Forge' })).toBeInTheDocument();
    expect(screen.getByRole('form', { name: 'sign in' })).toBeInTheDocument();
    expect(screen.queryByRole('region')).toBeNull();
    expect(container.querySelector('section')).toBeNull();
    const hats = [...container.querySelectorAll('img')];
    expect(hats.map((i) => i.getAttribute('src'))).toEqual(['/brand/hat-dark.svg', '/brand/hat-light.svg']);
    expect(hats[0].className).toContain('w-[72px]');
    const line = screen.getByTestId('auth-accent-line');
    expect(line.className).toContain('h-1');
    expect(line.className).toContain('bg-header-rule');
  });
});

describe('EmptyState', () => {
  test('falls back to the brand hat when no icon is given', () => {
    const { container } = render(<EmptyState title="No notes yet" />);
    const srcs = [...container.querySelectorAll('img')].map((i) => i.getAttribute('src'));
    expect(srcs).toEqual(['/brand/hat-dark.svg', '/brand/hat-light.svg']);
  });
});
