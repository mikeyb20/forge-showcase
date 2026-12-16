import { ThemeToggle } from '../common/ThemeToggle.tsx';
import { FontPicker } from '../common/FontPicker.tsx';
import { PalettePicker } from '../common/PalettePicker.tsx';
import { SettingsPanel } from './SettingsPanel.tsx';

/** Settings > Appearance: palette, font and light/dark mode, all per device. */
export function AppearanceTab() {
  return (
    <div className="space-y-8">
      <SettingsPanel title="Colour theme" hint="Pick a palette. It applies on this device only.">
        <PalettePicker />
      </SettingsPanel>
      <SettingsPanel title="Font" hint="It applies on this device only.">
        <FontPicker />
      </SettingsPanel>
      <SettingsPanel title="Mode" hint="Dark, light, or follow your system.">
        <ThemeToggle />
      </SettingsPanel>
    </div>
  );
}
