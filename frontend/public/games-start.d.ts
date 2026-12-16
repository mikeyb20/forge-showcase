// Types for games-start.js (plain JS so it ships as is; tests import it).
export declare const GAME_SAVES_MESSAGE_TYPE: 'forge-game-saves';
export interface SavesPrepared {
  backedUpAs: string | null;
  restored: boolean;
}
export declare function copyIndexedDb(src: string, dst: string, idb?: IDBFactory): Promise<boolean>;
export declare function prepareGameSaves(
  dataName: string,
  build: { commit: string; builtAt: string | null },
  opts?: { idb?: IDBFactory; storage?: Storage },
): Promise<SavesPrepared>;
export declare function runStartPage(doc?: Document, win?: Window): Promise<void>;
