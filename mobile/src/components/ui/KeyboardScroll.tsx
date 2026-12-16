import { forwardRef } from 'react';
import type { ScrollView, ScrollViewProps } from 'react-native';
import { KeyboardAwareScrollView } from 'react-native-keyboard-controller';

/** Room kept between the focused field and the keyboard, so the field's button shows too. */
export const KEYBOARD_FIELD_GAP = 96;

/**
 * Fix list 73: the scrolling form for every screen that types into fields. When the keyboard
 * opens (or focus moves to another field) the focused field scrolls up to sit
 * KEYBOARD_FIELD_GAP above the keyboard, and the end of the form can scroll above it.
 * Taps on buttons go through while the keyboard is up.
 */
export const KeyboardScroll = forwardRef<ScrollView, ScrollViewProps & { bottomOffset?: number }>(
  function KeyboardScroll({ bottomOffset = KEYBOARD_FIELD_GAP, keyboardShouldPersistTaps = 'handled', ...rest }, ref) {
    return (
      <KeyboardAwareScrollView
        ref={ref}
        bottomOffset={bottomOffset}
        keyboardShouldPersistTaps={keyboardShouldPersistTaps}
        {...rest}
      />
    );
  },
);
