import type { ImageSourcePropType } from 'react-native';
import hatDark from '../../assets/brand/hat-dark.png';
import hatLight from '../../assets/brand/hat-light.png';

/** The hat mark that reads on the current mode: navy on light, white on dark (as web BrandHat). */
export function hatFor(mode: 'light' | 'dark'): ImageSourcePropType {
  return mode === 'light' ? hatLight : hatDark;
}
