import { useCallback, useEffect, useMemo, useState } from 'react';
import { AppState, Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import { useIsFocused } from '@react-navigation/native';
import { THEMES, darkenHex } from '@forge/sdk';
import { useThemePreference } from '../theme/useThemePreference.ts';
import { useVisualTrack } from '../hooks/useVisualTrack.ts';
import { deckModeStore } from '../state/deckModeStore.ts';
import {
  formatDeckClock,
  nextDeckMode,
  type DeckMode,
} from '../state/deckVisualizer.ts';
import { ForgeDeckVisualizer, type DeckColors } from './ForgeDeckVisualizer.tsx';

export interface ForgeDeckProps {
  fileId: number;
  currentTime: number;
  duration: number;
  isPlaying: boolean;
  /** Height of the visualizer screen (the clock row sits above it). */
  screenHeight: number;
}

function useAppActive(): boolean {
  const [active, setActive] = useState(AppState.currentState === 'active');
  useEffect(() => {
    const sub = AppState.addEventListener('change', (s) => setActive(s === 'active'));
    return () => sub.remove();
  }, []);
  return active;
}

function useDeckMode(): [DeckMode, () => void] {
  const [mode, setMode] = useState<DeckMode>(() => deckModeStore.getMode());
  useEffect(() => {
    let alive = true;
    deckModeStore.hydrate().then((m) => {
      if (alive) setMode(m);
    });
    return () => {
      alive = false;
    };
  }, []);
  const toggle = useCallback(() => {
    setMode((m) => {
      const next = nextDeckMode(m);
      deckModeStore.setMode(next);
      return next;
    });
  }, []);
  return [mode, toggle];
}

/**
 * NowPlaying's "deck" panel: a dark LCD screen (always the dark variant of the
 * selected palette, like the web Forge Deck) with a glowing monospace clock, a
 * mode switch and the precomputed-spectrum visualizer.
 */
export function ForgeDeck({ fileId, currentTime, duration, isPlaying, screenHeight }: ForgeDeckProps) {
  const { themeName } = useThemePreference();
  const skin = THEMES[themeName].dark;
  const lcd = useMemo(() => darkenHex(skin.surfacePrimary, 0.35), [skin.surfacePrimary]);
  const colors = useMemo<DeckColors>(
    () => ({ a: skin.accent, b: skin.accentSecondary, dim: skin.textMuted }),
    [skin],
  );
  const focused = useIsFocused();
  const appActive = useAppActive();
  const visual = useVisualTrack(fileId);
  const [mode, toggleMode] = useDeckMode();
  const next = nextDeckMode(mode);

  return (
    <View
      style={[
        styles.bezel,
        { backgroundColor: skin.surfaceTertiary, borderColor: skin.borderDefault, shadowColor: skin.accent },
      ]}
    >
      <View style={[styles.lcd, { backgroundColor: lcd }]}>
        <View style={styles.header}>
          <Text
            style={[styles.clock, { color: skin.accent, textShadowColor: skin.accent }]}
            accessibilityElementsHidden
            importantForAccessibility="no"
          >
            {formatDeckClock(currentTime)}
          </Text>
          <Text
            style={[styles.state, { color: skin.textMuted }]}
            accessibilityElementsHidden
            importantForAccessibility="no"
          >
            {isPlaying ? 'PLAY' : 'PAUSE'}
          </Text>
          <View style={styles.spacer} />
          <Pressable
            onPress={toggleMode}
            hitSlop={10}
            accessibilityRole="button"
            accessibilityLabel={`Visualizer style: ${mode}. Switch to ${next}`}
            style={[styles.modeBtn, { borderColor: skin.accentSecondary }]}
          >
            <Text style={[styles.modeTxt, { color: skin.accentSecondary }]}>
              {mode.toUpperCase()}
            </Text>
          </Pressable>
        </View>
        <ForgeDeckVisualizer
          mode={mode}
          onToggleMode={toggleMode}
          status={visual.status}
          track={visual.track}
          currentTime={currentTime}
          duration={duration}
          isPlaying={isPlaying}
          active={focused && appActive}
          colors={colors}
          height={screenHeight}
        />
      </View>
    </View>
  );
}

const MONO = Platform.select({ ios: 'Menlo', default: 'monospace' });

const styles = StyleSheet.create({
  // Raised frame around a recessed screen: the darker LCD plus a black inner edge
  // stands in for the web deck's inset shadow. The accent glow is iOS-only
  // (Android elevation shadows can't be tinted reliably).
  bezel: {
    borderRadius: 14,
    borderWidth: StyleSheet.hairlineWidth,
    padding: 4,
    shadowOffset: { width: 0, height: 0 },
    shadowOpacity: 0.28,
    shadowRadius: 14,
  },
  lcd: {
    borderRadius: 10,
    borderWidth: 1,
    borderColor: '#00000099',
    paddingHorizontal: 10,
    paddingTop: 6,
    paddingBottom: 8,
    overflow: 'hidden',
  },
  header: { flexDirection: 'row', alignItems: 'center', marginBottom: 4 },
  clock: {
    fontFamily: MONO,
    fontSize: 18,
    fontWeight: '700',
    letterSpacing: 1,
    fontVariant: ['tabular-nums'],
    textShadowOffset: { width: 0, height: 0 },
    textShadowRadius: 8,
  },
  state: { fontFamily: MONO, fontSize: 10, letterSpacing: 1.5, marginLeft: 10 },
  spacer: { flex: 1 },
  modeBtn: {
    borderWidth: 1,
    borderRadius: 6,
    paddingHorizontal: 8,
    paddingVertical: 2,
  },
  modeTxt: { fontFamily: MONO, fontSize: 10, letterSpacing: 1.5, fontWeight: '700' },
});
