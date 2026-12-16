import { useContext } from 'react';
import type { ResolvedTheme } from '@forge/sdk';
import { ThemeContext } from './ThemeContext.ts';

export function useTheme(): ResolvedTheme {
  const theme = useContext(ThemeContext);
  if (!theme) throw new Error('useTheme must be used within a ThemeProvider');
  return theme;
}
