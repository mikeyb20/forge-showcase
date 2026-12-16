import { gameBuildLine, type Game } from '@forge/sdk';

export interface GameCardView {
  title: string;
  body: string;
  /** "Build abc1234, 13 Dec 2026, 41 MB", or a note that no build is live yet. */
  buildLine: string;
}

/**
 * The phone's "Play on a computer" card for a project with a game (fix item 80). The games
 * need a mouse, a keyboard and a big screen, so the phone only points at the website.
 */
export function gameCardView(game: Game): GameCardView {
  return {
    title: 'Play on a computer',
    body: `${game.title} plays in the browser on Forge's website (Projects, then Play). It needs a mouse, a keyboard and a big screen.`,
    buildLine: game.live ? gameBuildLine(game.live) : 'No build is live yet.',
  };
}
