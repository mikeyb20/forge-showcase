// Polyfill crypto.getRandomValues for React Native (Hermes doesn't ship it).
// Must be imported before anything that uses uuid / Web Crypto.
import './src/utils/crypto-shim';
// Gesture handler must be imported before any other module that uses it
// (RN docs requirement). Required for react-native-draggable-flatlist.
import 'react-native-gesture-handler';
import { registerRootComponent } from 'expo';

import App from './App';

// registerRootComponent calls AppRegistry.registerComponent('main', () => App);
// It also ensures that whether you load the app in Expo Go or in a native build,
// the environment is set up appropriately
registerRootComponent(App);
