import { render } from '@testing-library/react';
import { describe, expect, test } from 'vitest';
import { Markdown } from './Markdown.tsx';

describe('Markdown (AC-54, AC-140)', () => {
  test('wraps output in the shared .md styles; reading adds .md-reading', () => {
    const { container, rerender } = render(<Markdown>{'# Hi'}</Markdown>);
    expect(container.firstElementChild?.className).toBe('md');
    rerender(<Markdown reading>{'# Hi'}</Markdown>);
    expect(container.firstElementChild?.className).toBe('md md-reading');
  });

  test('raw HTML and scripts are not rendered', () => {
    const { container } = render(
      <Markdown>{'Hi <script>window.x=1</script><img src=x onerror="alert(1)"> [a](javascript:alert(1))'}</Markdown>,
    );
    expect(container.querySelector('script')).toBeNull();
    expect(container.querySelector('img[onerror]')).toBeNull();
    const a = container.querySelector('a');
    expect(a?.getAttribute('href') ?? '').not.toMatch(/javascript:/i);
  });

  test('external links open in a new tab, relative links stay (AC-53)', () => {
    const { container } = render(
      <Markdown>{'[out](https://example.com) and [in](/notes/3)'}</Markdown>,
    );
    const [out, inside] = Array.from(container.querySelectorAll('a'));
    expect(out.getAttribute('target')).toBe('_blank');
    expect(out.getAttribute('rel')).toBe('noopener noreferrer');
    expect(inside.getAttribute('target')).toBeNull();
  });
});
