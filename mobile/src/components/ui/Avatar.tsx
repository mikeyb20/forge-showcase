import { Image } from 'expo-image';
import { Text, View, type TextStyle } from 'react-native';
import { AVATAR_TEXT_COLOR, avatarColor, avatarInitial } from '@forge/sdk';
import { useTheme } from '../../theme/useTheme.ts';
import { makeStyles } from '../../theme/makeStyles.ts';

interface AvatarProps {
  uri?: string | null;
  name: string;
  size?: number;
  cacheKey?: string;
  /** When set, the initial sits on this user's fixed colour (F-20, AC-73). */
  userId?: number;
}

export function Avatar({ uri, name, size = 40, cacheKey, userId }: AvatarProps) {
  const t = useTheme();
  const styles = useStyles();
  const shape = { width: size, height: size, borderRadius: size / 2 };
  if (uri) {
    return (
      <Image
        source={{ uri }}
        style={shape}
        contentFit="cover"
        cachePolicy="memory-disk"
        recyclingKey={cacheKey}
      />
    );
  }
  const initial = avatarInitial(name);
  const personal = userId !== undefined;
  return (
    <View style={[styles.fallback, shape, personal && { backgroundColor: avatarColor(userId) }]}>
      <Text
        style={[styles.initial, { fontSize: size * 0.4 }, personal && { color: AVATAR_TEXT_COLOR }]}
      >
        {initial}
      </Text>
    </View>
  );
}

const useStyles = makeStyles((t) => ({
  fallback: {
    backgroundColor: t.surfaceTertiary,
    alignItems: 'center',
    justifyContent: 'center',
  },
  initial: {
    color: t.textPrimary,
    fontWeight: t.fontWeightSemibold as TextStyle['fontWeight'],
  },
}));
