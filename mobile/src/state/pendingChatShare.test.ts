import { afterEach, describe, expect, it } from 'vitest';
import { setPendingChatShare, takePendingChatShare } from './pendingChatShare.ts';

const input = { name: 'a.jpg', size: 1, uri: 'file:///a.jpg', mimeType: 'image/jpeg' };

afterEach(() => setPendingChatShare(null));

describe('pendingChatShare', () => {
  it('set then take returns it; second take is null (one-shot)', () => {
    setPendingChatShare(input);
    expect(takePendingChatShare()).toEqual(input);
    expect(takePendingChatShare()).toBeNull();
  });

  it('take with nothing pending is null', () => {
    expect(takePendingChatShare()).toBeNull();
  });
});
