import { fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, test, vi } from 'vitest';
import type { Project } from '@forge/sdk';
import { Showcase } from './Showcase.tsx';
import { SHOWCASE } from './showcaseData.ts';
import { matchShowcaseProject, repoNameOf } from './showcaseMatch.ts';

function proj(id: number, githubUrl: string | null): Project {
  return { id, owner_id: 1, title: `P${id}`, description_md: null, cover_image_path: null,
    github_url: githubUrl, demo_url: null, status: 'active', is_featured: false, is_public: false,
    tags: [], created_at: '2026-12-13T00:00:00Z', updated_at: '2026-12-13T00:00:00Z' };
}

describe('showcase: job-application cards', () => {
  test('three cards in order, each with the same parts', () => {
    render(<Showcase projects={[]} onOpen={vi.fn()} />);
    const cards = screen.getAllByRole('article');
    expect(cards.map((c) => within(c).getByRole('heading', { level: 2 }).textContent)).toEqual([
      'Forge', 'Arcane Industry', 'LeakDrill',
    ]);
    for (const card of cards) {
      expect(within(card).getByRole('list', { name: 'Stack' })).toBeInTheDocument();
      for (const part of ['What it shows', 'Hard problems', 'Proof']) {
        expect(within(card).getByText(part)).toBeInTheDocument();
      }
    }
  });

  test('copy stays skimmable: pitch at most 15 words, 2-3 bullets per section', () => {
    for (const p of SHOWCASE) {
      expect(p.pitch.split(/\s+/).length).toBeLessThanOrEqual(15);
      for (const list of [p.shows, p.hard]) {
        expect(list.length).toBeGreaterThanOrEqual(2);
        expect(list.length).toBeLessThanOrEqual(3);
      }
      // The way in is the Forge project page: no repo or development-copy links (Michael).
      expect(p.links).toEqual([]);
    }
  });

  test('a card opens its project page in Forge when one has the same GitHub repo', () => {
    const onOpen = vi.fn();
    render(
      <Showcase
        projects={[proj(7, 'https://github.com/mikeyb20/Arcane_Industry.git'), proj(8, null)]}
        onOpen={onOpen}
      />,
    );
    const buttons = screen.getAllByRole('button', { name: 'See the project' });
    expect(buttons).toHaveLength(1);
    fireEvent.click(buttons[0]);
    expect(onOpen).toHaveBeenCalledWith(7);
  });

  test('admins see what stops a card from opening: no project, or a private one', () => {
    const forge = { ...proj(1, 'https://github.com/mikeyb20/forge'), is_public: true };
    const ai = proj(2, 'https://github.com/mikeyb20/arcane_industry');
    const { rerender } = render(<Showcase projects={[forge, ai]} onOpen={vi.fn()} isAdmin />);
    const notes = screen.getAllByRole('note').map((n) => n.textContent);
    expect(notes).toEqual([
      'Only you can open this project. Make it public so visitors can.',
      'Add poker-trainer from GitHub so this card opens its project page.',
    ]);
    rerender(<Showcase projects={[forge, ai]} onOpen={vi.fn()} />);
    expect(screen.queryAllByRole('note')).toHaveLength(0);
  });

  test('repo names come from the end of a GitHub URL', () => {
    expect(repoNameOf('https://github.com/mikeyb20/poker-trainer')).toBe('poker-trainer');
    expect(repoNameOf('https://github.com/mikeyb20/forge/tree/main')).toBe('forge');
    expect(repoNameOf('https://example.com/x/forge')).toBeNull();
    expect(repoNameOf(null)).toBeNull();
    expect(matchShowcaseProject([proj(1, 'https://github.com/a/forge-old')], 'forge')).toBeUndefined();
  });
});
