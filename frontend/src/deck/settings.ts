import { THEME_NAMES, type ThemeName } from '@forge/sdk';

/** Visualizer modes, in the order V / a click on the screen cycles through them. */
export const DECK_MODES = ['bars', 'scope', 'ring', 'waterfall', 'ember'] as const;
export type DeckMode = (typeof DECK_MODES)[number];

/** `auto` follows the app's colour theme; the rest pin one of the three palettes. */
export type DeckSkin = 'auto' | ThemeName;
export const DECK_SKINS: readonly DeckSkin[] = ['auto', ...THEME_NAMES];

/** EQ centre frequencies (Hz). First is a low shelf, last a high shelf, the rest peaking. */
export const EQ_BANDS = [60, 170, 400, 1000, 2500, 6000, 12000] as const;
export const EQ_MIN_DB = -12;
export const EQ_MAX_DB = 12;

export const EQ_PRESETS = {
  flat: [0, 0, 0, 0, 0, 0, 0],
  bass: [7, 5, 2, 0, -1, 0, 1],
  vocal: [-2, -1, 1, 4, 4, 2, 0],
  night: [3, 2, 0, -1, -3, -5, -7],
} as const satisfies Record<string, readonly number[]>;
export type EqPresetName = keyof typeof EQ_PRESETS;
export const EQ_PRESET_NAMES = Object.keys(EQ_PRESETS) as EqPresetName[];

export interface DeckSettings {
  mode: DeckMode;
  skin: DeckSkin;
  /** dB per band, same length and order as `EQ_BANDS`. */
  eq: number[];
  /** Visual gain on the spectrum, 0.5–2.5. */
  sensitivity: number;
  /** AnalyserNode smoothingTimeConstant, 0–0.95. */
  smoothing: number;
  /** Bar count in `bars` mode, 12–96. */
  barCount: number;
  /** Peak-cap fall speed in px per frame, 0.2–3. */
  peakFall: number;
  /** Collapsed one-line view. */
  shade: boolean;
}

export const DEFAULT_DECK_SETTINGS: DeckSettings = {
  mode: 'bars',
  skin: 'auto',
  eq: [...EQ_PRESETS.flat],
  sensitivity: 1.2,
  smoothing: 0.78,
  barCount: 40,
  peakFall: 0.8,
  shade: false,
};

export const DECK_SETTINGS_KEY = 'forge_deck_settings';

function num(v: unknown, min: number, max: number, fallback: number): number {
  return typeof v === 'number' && Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : fallback;
}

/** Clamp one EQ gain to the slider range and whole dB. */
export function clampDb(db: number): number {
  if (!Number.isFinite(db)) return 0;
  return Math.round(Math.min(EQ_MAX_DB, Math.max(EQ_MIN_DB, db)));
}

/** True when every band is 0 dB (the audio graph is then not needed for sound). */
export function isFlat(eq: readonly number[]): boolean {
  return eq.every((g) => g === 0);
}

/** The preset whose gains match `eq` exactly, if any. */
export function matchPreset(eq: readonly number[]): EqPresetName | null {
  return (
    EQ_PRESET_NAMES.find((name) => EQ_PRESETS[name].every((g, i) => g === eq[i])) ?? null
  );
}

/**
 * Validate stored settings. Anything missing, unknown or out of range falls back
 * to the default for that field, so a stale or hand-edited value never breaks the deck.
 */
export function parseDeckSettings(raw: unknown): DeckSettings {
  const d = DEFAULT_DECK_SETTINGS;
  if (!raw || typeof raw !== 'object') return { ...d, eq: [...d.eq] };
  const r = raw as Record<string, unknown>;
  const mode = DECK_MODES.find((m) => m === r.mode) ?? d.mode;
  const skin = DECK_SKINS.find((s) => s === r.skin) ?? d.skin;
  const eq =
    Array.isArray(r.eq) && r.eq.length === EQ_BANDS.length && r.eq.every((g) => typeof g === 'number')
      ? (r.eq as number[]).map(clampDb)
      : [...d.eq];
  return {
    mode,
    skin,
    eq,
    sensitivity: num(r.sensitivity, 0.5, 2.5, d.sensitivity),
    smoothing: num(r.smoothing, 0, 0.95, d.smoothing),
    barCount: Math.round(num(r.barCount, 12, 96, d.barCount)),
    peakFall: num(r.peakFall, 0.2, 3, d.peakFall),
    shade: typeof r.shade === 'boolean' ? r.shade : d.shade,
  };
}

export function loadDeckSettings(storage: Pick<Storage, 'getItem'> | undefined = globalThis.localStorage): DeckSettings {
  try {
    const item = storage?.getItem(DECK_SETTINGS_KEY);
    return parseDeckSettings(item ? JSON.parse(item) : null);
  } catch {
    return parseDeckSettings(null);
  }
}

export function saveDeckSettings(
  s: DeckSettings,
  storage: Pick<Storage, 'setItem'> | undefined = globalThis.localStorage,
): void {
  try {
    storage?.setItem(DECK_SETTINGS_KEY, JSON.stringify(s));
  } catch {
    // Private mode / quota: settings just won't persist.
  }
}

/** Next item in a list, wrapping. */
export function cycle<T>(list: readonly T[], current: T): T {
  const i = list.indexOf(current);
  return list[(i + 1) % list.length]!;
}
