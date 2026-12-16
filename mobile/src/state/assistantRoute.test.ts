import { describe, expect, test } from 'vitest';
import { resolveAssistantRoute } from './assistantRoute.ts';

describe('resolveAssistantRoute', () => {
  test('item routes become detail screens', () => {
    expect(resolveAssistantRoute('/notes/9')).toEqual({
      kind: 'target', target: { stack: 'Notes', screen: 'NoteDetail', params: { noteId: 9 } },
    });
    expect(resolveAssistantRoute('/calendar/4')).toEqual({
      kind: 'target', target: { stack: 'Calendar', screen: 'EventDetail', params: { eventId: 4 } },
    });
    expect(resolveAssistantRoute('/chat/7')).toEqual({
      kind: 'target', target: { stack: 'Chat', screen: 'MessageThread', params: { channelId: 7 } },
    });
  });

  test('pages become tabs or More screens', () => {
    expect(resolveAssistantRoute('/')).toEqual({ kind: 'tab', tab: 'Home' });
    expect(resolveAssistantRoute('/calendar')).toEqual({ kind: 'tab', tab: 'Calendar' });
    expect(resolveAssistantRoute('/files')).toEqual({ kind: 'tab', tab: 'Files' });
    expect(resolveAssistantRoute('/music')).toEqual({ kind: 'tab', tab: 'Music' });
    expect(resolveAssistantRoute('/calculator')).toEqual({ kind: 'more', screen: 'Calculator' });
    expect(resolveAssistantRoute('/settings')).toEqual({ kind: 'more', screen: 'NotificationPrefs' });
    expect(resolveAssistantRoute('/search')).toEqual({ kind: 'search' });
    expect(resolveAssistantRoute('/library/')).toEqual({ kind: 'library', nav: { screen: 'LibraryHome', params: {} } });
  });

  test('pages the app lacks and unsafe paths give null', () => {
    for (const p of ['/activity', '/u/sam', '//evil', 'https://x', '/notes/../x', '', null]) {
      expect(resolveAssistantRoute(p)).toBeNull();
    }
  });

  test('projects open the read-only Projects screens', () => {
    expect(resolveAssistantRoute('/projects')).toEqual({ kind: 'tab', tab: 'Projects' });
    expect(resolveAssistantRoute('/projects/3')).toEqual({
      kind: 'target',
      target: { stack: 'Projects', screen: 'ProjectDetail', params: { projectId: 3 } },
    });
  });

  test('bad ids fall back to the tab', () => {
    expect(resolveAssistantRoute('/calendar/abc')).toEqual({ kind: 'tab', tab: 'Calendar' });
  });
});

describe('resolveAssistantRoute with a query (bug audit 2026-12-09)', () => {
  test('a page with ?query still resolves', () => {
    expect(resolveAssistantRoute('/calculator?mode=graph&expr=x%5E2')).toEqual({ kind: 'more', screen: 'Calculator' });
    expect(resolveAssistantRoute('/library?q=basil')).toEqual({ kind: 'library', nav: { screen: 'LibraryHome', params: { q: 'basil' } } });
    expect(resolveAssistantRoute('/notes/3?kind=report')).toEqual(resolveAssistantRoute('/notes/3'));
  });
});
