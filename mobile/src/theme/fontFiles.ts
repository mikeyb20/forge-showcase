import * as Font from 'expo-font';
import InterRegular from '../../assets/fonts/Inter-Regular.ttf';
import InterBold from '../../assets/fonts/Inter-Bold.ttf';
import OpenDyslexicRegular from '../../assets/fonts/OpenDyslexic-Regular.otf';
import OpenDyslexicBold from '../../assets/fonts/OpenDyslexic-Bold.otf';
import AtkinsonRegular from '../../assets/fonts/AtkinsonHyperlegible-Regular.ttf';
import AtkinsonBold from '../../assets/fonts/AtkinsonHyperlegible-Bold.ttf';
import LexendRegular from '../../assets/fonts/Lexend-Regular.ttf';
import LexendBold from '../../assets/fonts/Lexend-Bold.ttf';

// Bundled with the app (F-33, AC-145: no download, works offline). Keys must match
// FONTS[*].native in @forge/sdk; the files come from scripts/fonts/make-mobile-fonts.py.
export const FONT_FILES = {
  'Inter-Regular': InterRegular,
  'Inter-Bold': InterBold,
  'OpenDyslexic-Regular': OpenDyslexicRegular,
  'OpenDyslexic-Bold': OpenDyslexicBold,
  'AtkinsonHyperlegible-Regular': AtkinsonRegular,
  'AtkinsonHyperlegible-Bold': AtkinsonBold,
  'Lexend-Regular': LexendRegular,
  'Lexend-Bold': LexendBold,
};

/** Load every bundled font before the first render. A failure falls back to the device font. */
export async function loadAppFonts(): Promise<boolean> {
  try {
    await Font.loadAsync(FONT_FILES);
    return true;
  } catch {
    return false;
  }
}
