import { describe, expect, test } from 'vitest';
import type { AssistantReply } from '@forge/sdk';
import { assistantEntryModel } from './assistantModel.ts';

function reply(over: Partial<AssistantReply> = {}): AssistantReply {
  return {
    status: 'done', skill: 'answer', tier: 'read', message: 'Paris.',
    data: { kind: 'answer' }, page: null, confirmToken: null, expiresIn: null,
    model: 'Claude Opus 5.5', provider: 'claude', fellBack: false, ...over,
  };
}

describe('assistantEntryModel', () => {
  test('answers show the model that wrote them', () => {
    expect(assistantEntryModel({ id: 2, role: 'assistant', text: 'Paris.', reply: reply() })).toBe(
      'Claude Opus 5.5',
    );
  });

  test('a fallback answer says so', () => {
    const r = reply({ model: 'Qwen3-4B (local)', provider: 'local', fellBack: true });
    expect(assistantEntryModel({ id: 2, role: 'assistant', text: 'ok', reply: r })).toBe(
      'Qwen3-4B (local) · fallback',
    );
  });

  test('no line for user entries, errors, or replies without a model', () => {
    expect(assistantEntryModel({ id: 1, role: 'user', text: 'hi' })).toBeNull();
    expect(assistantEntryModel({ id: 3, role: 'assistant', text: 'down', error: true })).toBeNull();
    expect(
      assistantEntryModel({ id: 4, role: 'assistant', text: 'x', reply: reply({ model: null }) }),
    ).toBeNull();
  });
});
