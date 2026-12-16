import { describe, expect, it } from 'vitest';
import { ACTIVITY_ACTION_LABELS, describeActivityAction } from './activityLabels.ts';

describe('describeActivityAction', () => {
  it('test_describeActivityAction_server_emitted_actions', () => {
    // The exact action strings ActivityService emits (see server/src grep for
    // quoted "<entity>.<verb>" literals) — every one must have a label.
    const serverActions = [
      'file.upload', 'file.delete', 'folder.created', 'message.sent', 'channel.created',
      'project.created', 'project.deleted', 'playlist.created', 'playlist.deleted',
      'user.signup', 'user.login', 'user.profile_update', 'user.password_change',
      'user.avatar_upload',
    ];
    for (const action of serverActions) {
      expect(ACTIVITY_ACTION_LABELS[action], action).toBeDefined();
    }
  });

  it('test_describeActivityAction_known', () => {
    expect(describeActivityAction('file.upload')).toBe('uploaded a file');
    expect(describeActivityAction('folder.created')).toBe('created a folder');
    expect(describeActivityAction('user.login')).toBe('logged in');
  });

  it('test_describeActivityAction_unknown_falls_back_to_raw', () => {
    expect(describeActivityAction('widget.frobbed')).toBe('widget.frobbed');
  });
});
