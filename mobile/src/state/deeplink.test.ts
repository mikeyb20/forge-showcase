import { describe, expect, test } from 'vitest';
import { resolveNotificationDeeplink } from './deeplink.ts';

describe('resolveNotificationDeeplink', () => {
  test('chat path resolves to MessageThread with channelId', () => {
    expect(resolveNotificationDeeplink('/chat/12')).toEqual({
      stack: 'Chat',
      screen: 'MessageThread',
      params: { channelId: 12 },
    });
  });

  test('files path resolves to FileDetail with fileId', () => {
    expect(resolveNotificationDeeplink('/files/345')).toEqual({
      stack: 'Files',
      screen: 'FileDetail',
      params: { fileId: 345 },
    });
  });

  test('notes path resolves to NoteDetail with noteId', () => {
    expect(resolveNotificationDeeplink('/notes/9')).toEqual({
      stack: 'Notes',
      screen: 'NoteDetail',
      params: { noteId: 9 },
    });
    expect(resolveNotificationDeeplink('/notes/abc')).toBeNull();
  });

  test('AC-55, D-33: the brief-ready target opens the newest report', () => {
    const reports = {
      stack: 'Notes',
      screen: 'NoteList',
      params: { kind: 'report', openLatest: true },
    };
    expect(resolveNotificationDeeplink('/notes?kind=report')).toEqual(reports);
    expect(resolveNotificationDeeplink('notes/?kind=report')).toEqual(reports);
    expect(resolveNotificationDeeplink('/notes?kind=idea')).toBeNull();
    expect(resolveNotificationDeeplink('/notes/9?kind=report')).toEqual({
      stack: 'Notes',
      screen: 'NoteDetail',
      params: { noteId: 9 },
    });
  });

  test('events path resolves to EventDetail with eventId', () => {
    expect(resolveNotificationDeeplink('/events/7')).toEqual({
      stack: 'Calendar',
      screen: 'EventDetail',
      params: { eventId: 7 },
    });
  });

  test('projects path resolves to ProjectDetail with projectId', () => {
    expect(resolveNotificationDeeplink('/projects/12')).toEqual({
      stack: 'Projects',
      screen: 'ProjectDetail',
      params: { projectId: 12 },
    });
    expect(resolveNotificationDeeplink('/projects')).toBeNull();
    expect(resolveNotificationDeeplink('/projects/0')).toBeNull();
    expect(resolveNotificationDeeplink('/projects/my-slug')).toBeNull();
  });

  test('events path rejects non-positive, non-numeric, and traversal', () => {
    expect(resolveNotificationDeeplink('/events/0')).toBeNull();
    expect(resolveNotificationDeeplink('/events/abc')).toBeNull();
    expect(resolveNotificationDeeplink('/events/')).toBeNull();
    expect(resolveNotificationDeeplink('/events/../x')).toBeNull();
  });

  test('notifications path resolves to More stack', () => {
    expect(resolveNotificationDeeplink('/notifications')).toEqual({
      stack: 'More',
      screen: 'Notifications',
    });
  });

  test('rejects path traversal', () => {
    expect(resolveNotificationDeeplink('/files/../etc/passwd')).toBeNull();
    expect(resolveNotificationDeeplink('/chat/..')).toBeNull();
  });

  test('rejects null byte', () => {
    expect(resolveNotificationDeeplink('/chat/12\0')).toBeNull();
  });

  test('rejects unknown prefix', () => {
    expect(resolveNotificationDeeplink('/foo/1')).toBeNull();
    expect(resolveNotificationDeeplink('/admin/users')).toBeNull();
  });

  test('rejects non-numeric or non-positive id', () => {
    expect(resolveNotificationDeeplink('/chat/abc')).toBeNull();
    expect(resolveNotificationDeeplink('/files/0')).toBeNull();
    expect(resolveNotificationDeeplink('/chat/-3')).toBeNull();
    expect(resolveNotificationDeeplink('/files/3.14')).toBeNull();
  });

  test('handles null, undefined, and empty', () => {
    expect(resolveNotificationDeeplink(null)).toBeNull();
    expect(resolveNotificationDeeplink(undefined)).toBeNull();
    expect(resolveNotificationDeeplink('')).toBeNull();
  });

  test('accepts paths without leading slash', () => {
    expect(resolveNotificationDeeplink('chat/7')).toEqual({
      stack: 'Chat',
      screen: 'MessageThread',
      params: { channelId: 7 },
    });
  });
});
