import { createContext } from 'react';
import type { ResolvedTheme } from '@forge/sdk';

/** Null until a ThemeProvider mounts; useTheme() throws on null. */
export const ThemeContext = createContext<ResolvedTheme | null>(null);
