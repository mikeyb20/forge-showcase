import { describe, expect, test } from 'vitest';
import { addTags, hasTag, removeTag, suggestTags, tagInputError, toggleTag } from './tagEdit.ts';

describe('tag editing (AC-10)', () => {
  test('trims, splits on commas and skips case twins, keeping the first spelling', () => {
    expect(addTags(['Rust'], ' rust , cli,, Web ')).toEqual(['Rust', 'cli', 'Web']);
  });

  test('skips names over 64 characters and stops at 32 tags', () => {
    expect(addTags([], 'a'.repeat(65))).toEqual([]);
    const full = Array.from({ length: 32 }, (_, i) => `t${i}`);
    expect(addTags(full, 'more')).toEqual(full);
    expect(tagInputError(full, 'more')).toBe('At most 32 tags');
    expect(tagInputError(full, 'T1')).toBeNull();
    expect(tagInputError([], 'a'.repeat(65))).toBe('Tags are at most 64 characters');
  });

  test('remove and toggle ignore case', () => {
    expect(removeTag(['Rust', 'cli'], 'RUST')).toEqual(['cli']);
    expect(toggleTag(['Rust'], 'rust')).toEqual([]);
    expect(toggleTag([], 'Rust')).toEqual(['Rust']);
    expect(hasTag(['Rust'], ' rust ')).toBe(true);
  });

  test('suggestions: prefix matches first, then contains, never already picked', () => {
    const known = ['backend', 'cpp', 'c-sharp', 'docs', 'Rust'];
    expect(suggestTags(known, ['cpp'], 'c')).toEqual(['c-sharp', 'backend', 'docs']);
    expect(suggestTags(known, ['rust'], '')).toEqual(['backend', 'cpp', 'c-sharp', 'docs']);
  });
});
