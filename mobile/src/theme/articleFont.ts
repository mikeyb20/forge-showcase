import { useEffect, useState } from 'react';
import { Asset } from 'expo-asset';
import * as FileSystem from 'expo-file-system/legacy';
import { FONTS, type FontName } from '@forge/sdk';
import { FONT_FILES } from './fontFiles.ts';
import { articleFontFaceCss, articleFontStack, type ArticleFontFace } from '../state/libraryReader.ts';

/** Article font CSS per font, read once per app run (the files are bundled, F-33). */
const cache = new Map<FontName, Promise<ArticleFontFace[]>>();

async function readFace(module: number, weight: 400 | 700): Promise<ArticleFontFace | null> {
  try {
    const asset = Asset.fromModule(module);
    if (!asset.localUri) await asset.downloadAsync();
    const uri = asset.localUri ?? asset.uri;
    const base64 = await FileSystem.readAsStringAsync(uri, { encoding: FileSystem.EncodingType.Base64 });
    return { weight, base64, format: (asset.type || 'ttf').toLowerCase() };
  } catch {
    return null;
  }
}

function loadFaces(name: FontName): Promise<ArticleFontFace[]> {
  const native = FONTS[name].native;
  if (!native) return Promise.resolve([]);
  let p = cache.get(name);
  if (!p) {
    const files = FONT_FILES as Record<string, number>;
    const regular = files[native.regular];
    const bold = files[native.bold];
    p = Promise.all([
      regular != null ? readFace(regular, 400) : null,
      bold != null ? readFace(bold, 700) : null,
    ]).then((faces) => faces.filter((f): f is ArticleFontFace => f != null));
    cache.set(name, p);
  }
  return p;
}

/**
 * The picked font for articles (AC-266): its @font-face rules (bundled files as data URLs)
 * and the stack to use. Until the files are read, and for "This device's font", the device's
 * own font.
 */
export function useArticleFont(name: FontName): { faces: string; stack: string } {
  const fallback = FONTS.system.web;
  const [state, setState] = useState<{ name: FontName; faces: string } | null>(null);
  useEffect(() => {
    let live = true;
    void loadFaces(name).then((faces) => {
      if (live) setState({ name, faces: articleFontFaceCss(faces) });
    });
    return () => {
      live = false;
    };
  }, [name]);
  const faces = state && state.name === name ? state.faces : '';
  return { faces, stack: articleFontStack(faces !== '', fallback) };
}
