import { Image, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import type { LibraryBook } from '@forge/sdk';
import { useTheme } from '../../theme/useTheme.ts';

/** A book's 48 px icon from kiwix-serve, or a plain book glyph when it has none. */
export function BookIcon({ book, size = 36 }: { book: LibraryBook; size?: number }) {
  const t = useTheme();
  if (book.iconUrl) {
    return (
      <Image
        source={{ uri: book.iconUrl }}
        style={{ width: size, height: size, borderRadius: t.radSm }}
        accessibilityIgnoresInvertColors
      />
    );
  }
  return (
    <View
      style={{
        width: size,
        height: size,
        borderRadius: t.radSm,
        backgroundColor: t.surfaceTertiary,
        alignItems: 'center',
        justifyContent: 'center',
      }}
    >
      <Ionicons name="book-outline" size={size * 0.55} color={t.textMuted} />
    </View>
  );
}
