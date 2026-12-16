import { describe, expect, it } from 'vitest';
import { notePreview, stripMarkdownSyntax } from './noteFormat';

describe('notePreview', () => {
  it('returns empty string for empty body', () => {
    expect(notePreview('')).toBe('');
  });

  it('returns short body unchanged', () => {
    expect(notePreview('hello')).toBe('hello');
  });

  it('collapses whitespace and newlines to single spaces', () => {
    expect(notePreview('a\n\nb   c')).toBe('a b c');
  });

  it('truncates long bodies with an ellipsis', () => {
    const long = 'x'.repeat(200);
    const out = notePreview(long);
    expect(out.length).toBe(100);
    expect(out.endsWith('…')).toBe(true);
  });

  it('honors a custom max', () => {
    expect(notePreview('abcdef', 4)).toBe('abc…');
  });
});

describe('stripMarkdownSyntax', () => {
  it('strips headings, lists, emphasis, links and code', () => {
    expect(
      stripMarkdownSyntax('## Plan\n- **Buy** [milk](https://x.test)\n```sh\nls\n```\n> `ok`'),
    ).toBe('Plan\nBuy milk\nls\nok');
  });

  it('keeps underscores inside words (fix list 47)', () => {
    expect(stripMarkdownSyntax('Added foss.cooking_en_all_2026-11 and snake_case_name')).toBe(
      'Added foss.cooking_en_all_2026-11 and snake_case_name',
    );
    expect(stripMarkdownSyntax('a__b__c')).toBe('a__b__c');
  });

  it('still strips underscore and asterisk emphasis at word edges', () => {
    expect(stripMarkdownSyntax('_italic_ and __bold__, (_x_) **b** *i*')).toBe('italic and bold, (x) b i');
    expect(stripMarkdownSyntax('see _the file_ my_file_name')).toBe('see the file my_file_name');
  });

  it('pairs with notePreview for a one-line snippet', () => {
    expect(notePreview(stripMarkdownSyntax('# Title\n\n*a*  b'), 80)).toBe('Title a b');
  });
});

