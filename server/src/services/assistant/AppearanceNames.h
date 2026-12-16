#pragma once

// The web app's colour themes and fonts, as the set_theme / set_font skills offer them.
// Canonical lists: THEME_NAMES / THEMES and FONT_NAMES / FONTS in
// packages/forge-sdk/src/design/tokens.ts. packages/forge-sdk/src/design/appearanceNames.test.ts
// reads this file and fails when the two drift, so keep one entry per line, in the SDK's order:
//   {"name", "Label"},

#include <array>

namespace forge::appearance {

struct NamedChoice {
    const char* name;   // the value the web app stores
    const char* label;  // what the Settings page shows
};

// THEMES (palettes). Palettes are only ever added, never removed (tokens.ts).
inline constexpr std::array<NamedChoice, 4> kThemes{{
    {"m-blachford", "Navy & Copper"},
    {"night-forge", "Night Forge"},
    {"graphite-amber", "Graphite & Amber"},
    {"dusk-paper", "Dusk Paper"},
}};

// FONTS.
inline constexpr std::array<NamedChoice, 5> kFonts{{
    {"inter", "Inter"},
    {"opendyslexic", "OpenDyslexic"},
    {"atkinson", "Atkinson Hyperlegible"},
    {"lexend", "Lexend"},
    {"system", "This device's font"},
}};

// ThemeContext's mode (light, dark, or follow the device).
inline constexpr std::array<const char*, 3> kModes{{"light", "dark", "system"}};

} // namespace forge::appearance
