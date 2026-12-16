import type { AppTile } from './appTiles.ts';
import { navigateToAppTile } from './navigationRef.ts';

/** Run a tile: every tile opens a screen in the app (Library too, since M-45). */
export function openAppTile(tile: AppTile): void {
  navigateToAppTile(tile.target);
}
