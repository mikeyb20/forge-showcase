import { useContext } from 'react';
import { ThemePreferenceContext, type ThemePreferenceValue } from './ThemePreferenceContext.ts';

export function useThemePreference(): ThemePreferenceValue {
  const value = useContext(ThemePreferenceContext);
  if (!value) throw new Error('useThemePreference must be used within a ThemeProvider');
  return value;
}
