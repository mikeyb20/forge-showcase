import { useState } from 'react';
import { Modal, Pressable, StyleSheet, Text, View, type StyleProp, type ViewStyle } from 'react-native';
import { Image } from 'expo-image';
import Svg, { Circle, Defs, LinearGradient, Path, Rect, Stop } from 'react-native-svg';
import {
  COVER_INK, COVER_SHADES, coverInitials, coverShade, type CoverType,
} from '@forge/sdk';
import { hatFor } from '../../brand/hat.ts';
import { makeStyles } from '../../theme/makeStyles.ts';
import { OVERLAY_SCRIM } from '../../theme/constants.ts';
import { coverTileLayout } from './coverTileLayout.ts';

interface CoverTileProps {
  /** What the item is; shown on large tiles ("PLAYLIST") and read in the repick label. */
  type: CoverType;
  /** The item's name; its initials go on the tile. */
  name: string;
  /** Saved shade 0-11 from useCoverShades (@forge/sdk-react). Not loaded yet: shade 0. */
  shade?: number | null;
  /** A real cover or album art. Always wins; if it fails to load, the placeholder shows. */
  imageUrl?: string | null;
  /** Width and height in px (square). */
  size: number;
  /** Show the type word on large tiles. Default true. */
  showType?: boolean;
  /** Given (and the tile is header-size): a ◐ button opens the 12 shades; the pick goes here. */
  onRepick?: (shade: number) => void;
  style?: StyleProp<ViewStyle>;
}

/**
 * Placeholder cover on the phone (fix list 70, the web's fix-54 CoverTile): hat art, the
 * item's initials and its type on one of 12 brand shades, for a playlist, album, project or
 * folder without a real image. The shades are fixed brand colours, the same in every theme.
 */
export function CoverTile({
  type, name, shade, imageUrl, size, showType = true, onRepick, style,
}: CoverTileProps) {
  const styles = useStyles();
  const [imageFailed, setImageFailed] = useState(false);
  const [picking, setPicking] = useState(false);
  const showImage = !!imageUrl && !imageFailed;
  const s = coverShade(shade);
  const l = coverTileLayout(size, showType);
  const gradId = `cv-${s.id}`;

  return (
    <View
      style={[{ width: size, height: size }, style]}
      testID="cover-tile"
      accessibilityElementsHidden={!onRepick}
      importantForAccessibility={onRepick ? 'auto' : 'no-hide-descendants'}
    >
      <View style={[StyleSheet.absoluteFill, styles.clip, { borderRadius: l.radius }]}>
        {showImage ? (
          <Image
            source={{ uri: imageUrl }}
            style={StyleSheet.absoluteFill}
            contentFit="cover"
            cachePolicy="memory-disk"
            onError={() => setImageFailed(true)}
          />
        ) : (
          <>
            <Svg width={size} height={size} style={StyleSheet.absoluteFill}>
              <Defs>
                <LinearGradient id={gradId} x1="0" y1="0" x2="1" y2="1">
                  <Stop offset="0" stopColor={s.colorDeep} />
                  <Stop offset="1" stopColor={s.color} />
                </LinearGradient>
              </Defs>
              <Rect x="0" y="0" width={size} height={size} fill={`url(#${gradId})`} />
            </Svg>
            <Image
              source={hatFor('dark')}
              style={[styles.hat, l.hat]}
              contentFit="contain"
            />
            {l.initialsInset === null ? (
              <View style={[StyleSheet.absoluteFill, styles.centre]}>
                <Text style={[styles.initials, { fontSize: l.initialsSize }]} allowFontScaling={false}>
                  {coverInitials(name)}
                </Text>
              </View>
            ) : (
              <>
                <Text
                  style={[styles.initials, { fontSize: l.initialsSize, position: 'absolute', left: l.initialsInset, top: l.initialsInset }]}
                  allowFontScaling={false}
                >
                  {coverInitials(name)}
                </Text>
                <Text
                  style={[styles.typeWord, { fontSize: l.typeSize, left: l.typeInset, bottom: l.typeInset }]}
                  allowFontScaling={false}
                >
                  {type.toUpperCase()}
                </Text>
              </>
            )}
          </>
        )}
      </View>
      {onRepick && !showImage && l.repick && (
        <Pressable
          onPress={() => setPicking(true)}
          accessibilityRole="button"
          accessibilityLabel={`Change the ${type} colour of ${name}`}
          hitSlop={6}
          style={[
            styles.repickBtn,
            { width: l.repick.size, height: l.repick.size, top: l.repick.inset, right: l.repick.inset },
          ]}
        >
          {/* ◐: ring + filled right half, as on the web tile. */}
          <Svg width={16} height={16} viewBox="0 0 16 16">
            <Circle cx="8" cy="8" r="6" fill="none" stroke={COVER_INK} strokeWidth="1.5" />
            <Path d="M8 2a6 6 0 0 1 0 12z" fill={COVER_INK} />
          </Svg>
        </Pressable>
      )}
      {onRepick && (
        <CoverShadePicker
          visible={picking}
          current={shade ?? 0}
          onPick={(i) => {
            setPicking(false);
            onRepick(i);
          }}
          onClose={() => setPicking(false)}
        />
      )}
    </View>
  );
}

function CoverShadePicker({
  visible, current, onPick, onClose,
}: { visible: boolean; current: number; onPick: (shade: number) => void; onClose: () => void }) {
  const styles = useStyles();
  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
      <Pressable style={styles.backdrop} onPress={onClose} accessibilityLabel="Close">
        <Pressable style={styles.sheet} onPress={(e) => e.stopPropagation()}>
          <Text style={styles.sheetTitle}>Cover colour</Text>
          <View style={styles.swatches} accessibilityRole="radiogroup">
            {COVER_SHADES.map((opt, i) => (
              <Pressable
                key={opt.id}
                onPress={() => onPick(i)}
                accessibilityRole="radio"
                accessibilityLabel={opt.name}
                accessibilityState={{ selected: i === current }}
                style={[styles.swatchWrap, i === current && styles.swatchSelected]}
              >
                <Svg width={40} height={40}>
                  <Defs>
                    <LinearGradient id={`sw-${opt.id}`} x1="0" y1="0" x2="1" y2="1">
                      <Stop offset="0" stopColor={opt.colorDeep} />
                      <Stop offset="1" stopColor={opt.color} />
                    </LinearGradient>
                  </Defs>
                  <Rect x="0" y="0" width="40" height="40" rx="8" fill={`url(#sw-${opt.id})`} />
                </Svg>
              </Pressable>
            ))}
          </View>
        </Pressable>
      </Pressable>
    </Modal>
  );
}

const useStyles = makeStyles((t) => ({
  clip: { overflow: 'hidden' },
  centre: { alignItems: 'center', justifyContent: 'center' },
  hat: { position: 'absolute', opacity: 0.28 },
  initials: { color: COVER_INK, fontWeight: '700', letterSpacing: -0.5 },
  typeWord: {
    position: 'absolute',
    color: COVER_INK,
    fontWeight: '500',
    letterSpacing: 1.4,
    opacity: 0.85,
  },
  repickBtn: {
    position: 'absolute',
    borderRadius: 999,
    backgroundColor: 'rgba(0,0,0,0.35)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  backdrop: { flex: 1, backgroundColor: OVERLAY_SCRIM, justifyContent: 'center', alignItems: 'center' },
  sheet: {
    backgroundColor: t.surfaceElevated,
    borderRadius: t.radLg,
    padding: t.spaceLg,
    maxWidth: 320,
  },
  sheetTitle: { color: t.textPrimary, fontSize: t.fontSizeMd, fontWeight: '600', marginBottom: t.spaceMd },
  swatches: { flexDirection: 'row', flexWrap: 'wrap', gap: t.spaceSm, width: 4 * 48 + 3 * t.spaceSm },
  swatchWrap: { padding: 2, borderRadius: 10, borderWidth: 2, borderColor: 'transparent' },
  swatchSelected: { borderColor: t.accent },
}));
