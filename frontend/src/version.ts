declare const __FORGE_VERSION__: string | undefined;

/** The commit this bundle was built from (vite.config.ts), or "dev" in tests and odd builds. */
export const APP_VERSION: string =
  typeof __FORGE_VERSION__ === 'string' && __FORGE_VERSION__ ? __FORGE_VERSION__ : 'dev';
