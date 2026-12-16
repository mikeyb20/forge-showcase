import { getApiClient } from '../configure.ts';
import type { CoverType } from '../design/covers.ts';

/** Most keys the server takes in one GET /api/v1/covers call. */
export const COVER_KEYS_PER_CALL = 200;

interface RawCoverShades {
  type: CoverType;
  shades: Record<string, number>;
}

interface RawCoverShade {
  type: CoverType;
  key: string;
  shade: number;
}

export const coversApi = {
  /**
   * Saved shades for `keys` (see coverKey), key -> 0-11. Keys never seen before are given the
   * least-used shade and saved by the server, so call it with the items on screen. Duplicates
   * are dropped and long lists go 200 keys per call. No keys: no call.
   */
  async shades(type: CoverType, keys: readonly string[]): Promise<Record<string, number>> {
    const unique = Array.from(new Set(keys));
    const out: Record<string, number> = {};
    for (let i = 0; i < unique.length; i += COVER_KEYS_PER_CALL) {
      const chunk = unique.slice(i, i + COVER_KEYS_PER_CALL);
      const q = new URLSearchParams({ type, keys: chunk.join(',') });
      const data = await getApiClient().get<RawCoverShades>(`/api/v1/covers?${q.toString()}`);
      Object.assign(out, data.shades);
    }
    return out;
  },

  /** The user's repick: save `shade` (0-11) for one item. Returns the saved shade. */
  async setShade(type: CoverType, key: string, shade: number): Promise<number> {
    const data = await getApiClient().put<RawCoverShade>(
      `/api/v1/covers/${encodeURIComponent(type)}/${encodeURIComponent(key)}`,
      { shade },
    );
    return data.shade;
  },
};
