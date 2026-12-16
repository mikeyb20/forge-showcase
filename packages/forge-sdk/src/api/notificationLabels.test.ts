import { describe, expect, test } from 'vitest';
import { formatEventTypeLabel } from './notifications.ts';

describe('formatEventTypeLabel (fix item 56: shared by web and phone)', () => {
  test('uses the curated label for known event types', () => {
    expect(formatEventTypeLabel('chat_message')).toBe('Chat messages');
    expect(formatEventTypeLabel('file_shared')).toBe('File shares');
    expect(formatEventTypeLabel('backup_status')).toBe('Backup alerts');
    expect(formatEventTypeLabel('automation_report')).toBe('Brief ready');
  });

  test('prettifies unknown event types', () => {
    expect(formatEventTypeLabel('project_comment')).toBe('Project comment');
    expect(formatEventTypeLabel('mention')).toBe('Mention');
  });

  test('is safe on an empty string', () => {
    expect(formatEventTypeLabel('')).toBe('');
  });
});
