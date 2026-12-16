import { useContext, useMemo } from 'react';
import { StyleSheet } from 'react-native';
import type { ResolvedTheme } from '@forge/sdk';
import { useTheme } from './useTheme.ts';
import { FontContext } from './FontContext.ts';
import { applyFont } from './applyFont.ts';

/**
 * Bind a StyleSheet factory to the active theme. Define ONCE at module scope:
 *   const useStyles = makeStyles((t) => ({ container: { backgroundColor: t.surfacePrimary } }));
 * then inside the component: const styles = useStyles();
 * Memoized per theme reference (ThemeProvider keeps `theme` stable per mode) and font: every
 * text style gets the picked font (F-33, see applyFont).
 */
export function makeStyles<T extends StyleSheet.NamedStyles<T>>(
  factory: (theme: ResolvedTheme) => T,
): () => T {
  return function useStyles(): T {
    const theme = useTheme();
    const font = useContext(FontContext);
    return useMemo(() => StyleSheet.create(applyFont(factory(theme), font)), [theme, font]);
  };
}
