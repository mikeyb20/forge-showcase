import { useEffect, useRef } from 'react';
import { Animated, type DimensionValue } from 'react-native';
import { useTheme } from '../../theme/useTheme.ts';
import { makeStyles } from '../../theme/makeStyles.ts';

interface SkeletonProps {
  width?: DimensionValue;
  height?: number;
  lines?: number;
}

const LINE_WIDTHS: readonly DimensionValue[] = ['75%', '50%', '85%'];

export function Skeleton({ width = '100%', height = 16, lines }: SkeletonProps) {
  const t = useTheme();
  const styles = useStyles();
  const opacity = useRef(new Animated.Value(0.4)).current;

  useEffect(() => {
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(opacity, { toValue: 1, duration: t.durationSlow, useNativeDriver: true }),
        Animated.timing(opacity, { toValue: 0.4, duration: t.durationSlow, useNativeDriver: true }),
      ]),
    );
    loop.start();
    return () => loop.stop();
  }, [opacity, t.durationSlow]);

  if (lines && lines > 0) {
    return (
      <Animated.View style={{ opacity }}>
        {Array.from({ length: lines }).map((_, i) => (
          <Animated.View
            key={i}
            style={[styles.bar, { width: LINE_WIDTHS[i % LINE_WIDTHS.length], height, marginBottom: 8 }]}
          />
        ))}
      </Animated.View>
    );
  }
  return <Animated.View style={[styles.bar, { width, height, opacity }]} />;
}

const useStyles = makeStyles((t) => ({
  bar: { backgroundColor: t.surfaceTertiary, borderRadius: 4 },
}));
