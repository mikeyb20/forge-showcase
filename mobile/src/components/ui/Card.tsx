import { StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';
import type { ReactNode } from 'react';
import { makeStyles } from '../../theme/makeStyles.ts';

interface CardProps {
  children: ReactNode;
  style?: StyleProp<ViewStyle>;
}

export function Card({ children, style }: CardProps) {
  const styles = useStyles();
  return <View style={[styles.card, style]}>{children}</View>;
}

const useStyles = makeStyles((t) => ({
  card: {
    backgroundColor: t.surfaceSecondary,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: t.borderDefault,
    borderRadius: t.radLg,
    padding: t.spaceLg,
  },
}));
