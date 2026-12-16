#!/usr/bin/env python3
"""Make the phone app's font files from the same @fontsource files the web app serves (D-40).

React Native on Android needs one static TTF per weight, so this decompresses the latin woff2
files and, for the variable fonts (Inter, Lexend), cuts static 400 and 700 instances.
Run from the repo root after `npm ci`:  python3 scripts/fonts/make-mobile-fonts.py
Needs: pip install fonttools brotli. Output: mobile/assets/fonts/*.ttf|otf (committed).
Family names here must match FONTS[*].native in packages/forge-sdk/src/design/tokens.ts.
"""
import os
import sys
from fontTools.ttLib import TTFont
from fontTools.varLib import instancer

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
OUT = os.path.join(ROOT, 'mobile', 'assets', 'fonts')


def pkg_files(pkg: str) -> str:
    for base in (os.path.join(ROOT, 'node_modules'), os.path.join(ROOT, 'frontend', 'node_modules')):
        p = os.path.join(base, pkg, 'files')
        if os.path.isdir(p):
            return p
    sys.exit(f'{pkg} not installed; run npm ci first')


# (output name, package, file, variable weight or None)
FONTS = [
    ('Inter-Regular', '@fontsource-variable/inter', 'inter-latin-wght-normal.woff2', 400),
    ('Inter-Bold', '@fontsource-variable/inter', 'inter-latin-wght-normal.woff2', 700),
    ('OpenDyslexic-Regular', '@fontsource/opendyslexic', 'opendyslexic-latin-400-normal.woff2', None),
    ('OpenDyslexic-Bold', '@fontsource/opendyslexic', 'opendyslexic-latin-700-normal.woff2', None),
    ('AtkinsonHyperlegible-Regular', '@fontsource/atkinson-hyperlegible', 'atkinson-hyperlegible-latin-400-normal.woff2', None),
    ('AtkinsonHyperlegible-Bold', '@fontsource/atkinson-hyperlegible', 'atkinson-hyperlegible-latin-700-normal.woff2', None),
    ('Lexend-Regular', '@fontsource-variable/lexend', 'lexend-latin-wght-normal.woff2', 400),
    ('Lexend-Bold', '@fontsource-variable/lexend', 'lexend-latin-wght-normal.woff2', 700),
]

os.makedirs(OUT, exist_ok=True)
for name, pkg, fname, wght in FONTS:
    font = TTFont(os.path.join(pkg_files(pkg), fname))
    if wght is not None:
        font = instancer.instantiateVariableFont(font, {'wght': wght}, updateFontNames=True)
    font.flavor = None
    ext = 'otf' if font.sfntVersion == 'OTTO' else 'ttf'  # OpenDyslexic ships CFF outlines
    dest = os.path.join(OUT, f'{name}.{ext}')
    font.save(dest)
    print(f'{dest} {os.path.getsize(dest)} bytes')
