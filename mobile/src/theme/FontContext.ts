import { createContext, useContext } from 'react';
import type { FontName } from '@forge/sdk';

/** The font all app text uses (F-33). Outside a ThemeProvider (tests) it is the device font,
 *  so makeStyles leaves styles untouched. */
export const FontContext = createContext<FontName>('system');

/** The picked font, for styles built outside makeStyles (e.g. Markdown themes). */
export function useFontName(): FontName {
  return useContext(FontContext);
}
