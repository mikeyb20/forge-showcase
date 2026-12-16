import { CrossfadeSetting } from '../media/CrossfadeSetting.tsx';
import { SettingsPanel } from './SettingsPanel.tsx';

/** Settings > Playback. */
export function PlaybackTab() {
  return (
    <div className="space-y-8">
      <SettingsPanel
        title="Crossfade"
        hint="Fade the next song in over the end of the current one. Skipping is always a clean cut. Applies on this device only."
      >
        <CrossfadeSetting />
      </SettingsPanel>
    </div>
  );
}
