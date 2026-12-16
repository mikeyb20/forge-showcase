import { describe, expect, it } from 'vitest';
import { errorMessage, NotFoundError } from './errors.ts';

describe('errorMessage', () => {
  it('uses the message of an SdkError or plain Error', () => {
    expect(errorMessage(new NotFoundError('no such file'), 'fallback')).toBe('no such file');
    expect(errorMessage(new Error('boom'), 'fallback')).toBe('boom');
  });
  it('falls back for anything that is not an Error', () => {
    expect(errorMessage('boom', 'Failed to load')).toBe('Failed to load');
    expect(errorMessage(undefined, 'Failed to load')).toBe('Failed to load');
    expect(errorMessage({ message: 'x' }, 'Failed to load')).toBe('Failed to load');
  });
});
