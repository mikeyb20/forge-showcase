import { BRAND, BRAND_ABOUT_POINTS } from '@forge/sdk';
import { APP_VERSION } from '../../version.ts';
import { BrandHat } from './BrandHat.tsx';

/** Settings > About (AC-67): the hat, "Forge", the version and what the demo shows. No byline. */
export function AboutPanel() {
  return (
    <div className="bg-surface-secondary rounded-lg border border-border-default p-6">
      <div className="flex flex-col sm:flex-row items-center gap-6">
        <BrandHat className="w-24 h-24" />
        <div className="text-center sm:text-left">
          <h3 className="text-2xl font-bold text-text-primary">{BRAND.product}</h3>
          <p className="text-sm text-text-secondary">Version {APP_VERSION}</p>
        </div>
      </div>

      <h4 className="mt-6 text-sm font-semibold text-text-primary">What this demo shows</h4>
      <ul className="mt-2 space-y-1 text-sm text-text-secondary list-disc pl-5">
        {BRAND_ABOUT_POINTS.map((point) => (
          <li key={point}>{point}</li>
        ))}
      </ul>
    </div>
  );
}
