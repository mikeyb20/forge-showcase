// Minimal `crypto.getRandomValues` polyfill for React Native (Hermes ships
// no Web Crypto). Used by `uuid` for v4 generation. We don't need
// cryptographic-grade randomness here — only uniqueness for chat tempIds and
// similar — so `Math.random()` is sufficient and avoids a native rebuild.
// If this app ever needs CSPRNG values, swap to `react-native-get-random-values`
// (native module) and rebuild the APK.

type IntArray =
  | Int8Array
  | Uint8Array
  | Uint8ClampedArray
  | Int16Array
  | Uint16Array
  | Int32Array
  | Uint32Array;

declare const globalThis: { crypto?: { getRandomValues?: <T extends IntArray>(arr: T) => T } };

if (typeof globalThis.crypto === 'undefined') {
  globalThis.crypto = {};
}

if (!globalThis.crypto.getRandomValues) {
  globalThis.crypto.getRandomValues = function getRandomValues<T extends IntArray>(arr: T): T {
    for (let i = 0; i < arr.length; i++) {
      arr[i] = Math.floor(Math.random() * 256);
    }
    return arr;
  };
}
