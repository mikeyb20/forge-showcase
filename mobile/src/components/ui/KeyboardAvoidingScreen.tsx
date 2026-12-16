import { useContext, type ReactNode } from 'react';
import { type StyleProp, type ViewStyle } from 'react-native';
import Animated, { useAnimatedStyle } from 'react-native-reanimated';
import { useReanimatedKeyboardAnimation } from 'react-native-keyboard-controller';
import { BottomTabBarHeightContext } from '@react-navigation/bottom-tabs';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { bottomGap, keyboardPad } from '../../state/keyboardPad.ts';

interface KeyboardAvoidingScreenProps {
  children: ReactNode;
  style?: StyleProp<ViewStyle>;
  /** Set when the screen sits inside a SafeAreaView that pads the bottom inset itself
   *  (Login, Onboarding): that inset is part of the gap under the screen. */
  insideBottomSafeArea?: boolean;
}

/**
 * E17 (third try, after fixes 43 and 73): a screen part that rises above the keyboard, so
 * what you type and the buttons under it stay in sight. The app draws edge to edge, so
 * Android never resizes the window for the keyboard; this adds the padding instead.
 *
 * Fix 73 measured its own top with measureInWindow and let the library's padding view do
 * `keyboard + top + height - screen`. On Samsung phones with 3-button navigation that came
 * out about a nav bar short. Now nothing is measured: the keyboard height is the full IME
 * inset (App.tsx tells KeyboardProvider the bars are see-through), and the gap under this
 * screen is known from navigation (tab bar + mini player) or the safe-area inset. The
 * arithmetic is `state/keyboardPad.ts` and is unit tested.
 */
export function KeyboardAvoidingScreen({
  children,
  style,
  insideBottomSafeArea = false,
}: KeyboardAvoidingScreenProps) {
  const tabBar = useContext(BottomTabBarHeightContext);
  const insets = useSafeAreaInsets();
  const gap = bottomGap({
    tabBar,
    safeAreaBottom: insideBottomSafeArea ? insets.bottom : 0,
  });
  // height is negative while the keyboard is up (library convention) and animates with it.
  const { height } = useReanimatedKeyboardAnimation();
  const padStyle = useAnimatedStyle(() => ({ paddingBottom: keyboardPad(height.value, gap) }), [gap]);
  return <Animated.View style={[{ flex: 1 }, style, padStyle]}>{children}</Animated.View>;
}
