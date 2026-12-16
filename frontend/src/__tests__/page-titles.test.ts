/// <reference types="node" />
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pageTitle } from '../components/layout/pageTitles';

// AC-69: pages whose body only repeated their own name keep that name as a visually hidden h1
// (the header shows it, AC-68). A source check, because these pages need the whole app to render.
const PAGES: Array<[file: string, route: string]> = [
  ['components/calendar/CalendarView.tsx', '/calendar'],
  ['pages/ActivityPage.tsx', '/activity'],
  ['pages/SettingsPage.tsx', '/settings'],
  ['pages/ProfilePage.tsx', '/profile'],
  ['pages/SearchPage.tsx', '/search'],
  ['pages/LibraryPage.tsx', '/library'],
];

describe('AC-69: page names live in the header, pages keep a hidden h1', () => {
  it.each(PAGES)('%s', (file, route) => {
    const src = readFileSync(resolve(process.cwd(), 'src', file), 'utf8');
    const h1s = [...src.matchAll(/<h1\b([^>]*)>([^<]*)<\/h1>/g)];
    expect(h1s).toHaveLength(1);
    const [, attrs, text] = h1s[0];
    expect(attrs).toContain('className="sr-only"');
    expect(text.trim()).toBe(pageTitle(route));
  });
});
