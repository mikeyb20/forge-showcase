import { describe, expect, it } from 'vitest';
import { stripMarkdownSyntax } from './markdownPreview.ts';

describe('stripMarkdownSyntax', () => {
  it('strips heading markers', () => {
    expect(stripMarkdownSyntax('## 2026-06-10\n\nMoved deploy')).toBe(
      '2026-06-10\n\nMoved deploy',
    );
  });

  it('strips list markers and emphasis', () => {
    expect(stripMarkdownSyntax('- Eggs\n- Oat milk\n**Goal:** done')).toBe(
      'Eggs\nOat milk\nGoal: done',
    );
  });

  it('keeps link labels, drops urls', () => {
    expect(stripMarkdownSyntax('see [the docs](https://x.test) now')).toBe('see the docs now');
  });

  it('unwraps inline code and drops fences', () => {
    expect(stripMarkdownSyntax('```bash\nsystemctl status forge\n```\nrun `ls` ok')).toBe(
      'systemctl status forge\nrun ls ok',
    );
  });

  it('strips blockquotes and numbered lists', () => {
    expect(stripMarkdownSyntax('> quote\n1. *The Design of Everyday Things*')).toBe(
      'quote\nThe Design of Everyday Things',
    );
  });

  it('passes plain text through unchanged', () => {
    expect(stripMarkdownSyntax('just a plain sentence')).toBe('just a plain sentence');
  });
});
