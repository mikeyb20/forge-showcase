import { BRAND_ASSETS } from './brandAssets.ts';

/**
 * The emblem's hat in the colour that reads on the current mode: white on dark, navy on light.
 * Switches by CSS (the `light:` variant), so it needs no theme context. Decorative.
 */
export function BrandHat({ className = 'w-12 h-12' }: { className?: string }) {
  return (
    <>
      <img src={BRAND_ASSETS.hatDark} alt="" aria-hidden="true" className={`${className} block light:hidden`} />
      <img src={BRAND_ASSETS.hatLight} alt="" aria-hidden="true" className={`${className} hidden light:block`} />
    </>
  );
}
