import { useState, useEffect, useCallback } from 'react';
import { Cloud, CloudRain, CloudSnow, Sun, CloudLightning, CloudDrizzle, CloudFog, Wind, Droplets, MapPin, Settings } from 'lucide-react';
import { dashboardApi } from '@forge/sdk';
import { logger } from '../../utils/logger.ts';
import type { WeatherData } from '@forge/sdk';

const ICON_MAP: Record<string, React.FC<{ className?: string }>> = {
  '01d': Sun, '01n': Sun,
  '02d': Cloud, '02n': Cloud,
  '03d': Cloud, '03n': Cloud,
  '04d': Cloud, '04n': Cloud,
  '09d': CloudDrizzle, '09n': CloudDrizzle,
  '10d': CloudRain, '10n': CloudRain,
  '11d': CloudLightning, '11n': CloudLightning,
  '13d': CloudSnow, '13n': CloudSnow,
  '50d': CloudFog, '50n': CloudFog,
};

interface WeatherWidgetProps {
  config: Record<string, unknown>;
  onConfigChange: (config: Record<string, unknown>) => void;
}

export function WeatherWidget({ config, onConfigChange }: WeatherWidgetProps) {
  const [weather, setWeather] = useState<WeatherData | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [showSettings, setShowSettings] = useState(false);
  const [locationInput, setLocationInput] = useState('');

  const location = (config.location as string) || '';
  const units = (config.units as string) || 'metric';

  const fetchWeather = useCallback(async () => {
    if (!location) return;
    setLoading(true);
    setError('');
    try {
      const data = await dashboardApi.getWeather(location, units);
      setWeather(data);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to load weather';
      setError(msg);
      logger.error('dashboard', 'Weather fetch failed', err);
    } finally {
      setLoading(false);
    }
  }, [location, units]);

  useEffect(() => {
    fetchWeather();
    if (!location) return;
    const interval = setInterval(fetchWeather, 30 * 60 * 1000);
    return () => clearInterval(interval);
  }, [fetchWeather, location]);

  const handleSaveLocation = () => {
    if (!locationInput.trim()) return;
    onConfigChange({ ...config, location: locationInput.trim(), units });
    setShowSettings(false);
  };

  if (!location || showSettings) {
    return (
      <div className="flex flex-col gap-3 h-full justify-center">
        <p className="text-sm text-text-secondary">Set your location:</p>
        <input
          type="text"
          value={locationInput || location}
          onChange={(e) => setLocationInput(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && handleSaveLocation()}
          placeholder="e.g. Toronto or Toronto, CA"
          className="px-3 py-2 text-sm bg-surface-primary border border-border-default rounded-md text-text-primary placeholder:text-text-muted focus:outline-none focus:ring-1 focus:ring-accent"
        />
        <div className="flex gap-2">
          <button
            onClick={handleSaveLocation}
            className="px-3 py-1.5 text-xs font-medium bg-accent text-on-accent rounded-md hover:bg-accent/80"
          >
            Save
          </button>
          {location && (
            <button
              onClick={() => setShowSettings(false)}
              className="px-3 py-1.5 text-xs text-text-muted hover:text-text-primary"
            >
              Cancel
            </button>
          )}
        </div>
      </div>
    );
  }

  if (loading && !weather) {
    return (
      <div className="flex items-center justify-center h-full">
        <div className="w-6 h-6 border-2 border-border-default border-t-accent rounded-full animate-spin" />
      </div>
    );
  }

  if (error) {
    return (
      <div className="flex flex-col items-center justify-center h-full gap-2 text-sm text-text-muted">
        <Cloud className="w-8 h-8" />
        <span>{error}</span>
        <button
          onClick={() => setShowSettings(true)}
          className="text-xs text-accent hover:underline"
        >
          Change location
        </button>
      </div>
    );
  }

  if (!weather) return null;

  const CurrentIcon = ICON_MAP[weather.current.icon] || Cloud;
  const tempUnit = units === 'imperial' ? 'F' : 'C';

  return (
    <div className="flex flex-col h-full gap-2">
      <div className="flex items-start justify-between">
        <div className="flex items-center gap-2">
          <CurrentIcon className="w-10 h-10 text-accent" />
          <div>
            <div className="text-2xl font-bold text-text-primary">
              {Math.round(weather.current.temp)}&deg;{tempUnit}
            </div>
            <div className="text-xs text-text-secondary">{weather.current.conditions}</div>
          </div>
        </div>
        <button
          onClick={() => setShowSettings(true)}
          className="p-1 text-text-muted hover:text-text-primary"
        >
          <Settings className="w-3.5 h-3.5" />
        </button>
      </div>

      <div className="flex items-center gap-3 text-xs text-text-muted">
        <span className="flex items-center gap-1">
          <Wind className="w-3 h-3" />
          Feels {Math.round(weather.current.feels_like)}&deg;
        </span>
        <span className="flex items-center gap-1">
          <Droplets className="w-3 h-3" />
          {weather.current.humidity}%
        </span>
        {weather.current.location && (
          <span className="flex items-center gap-1">
            <MapPin className="w-3 h-3" />
            {weather.current.location}
          </span>
        )}
      </div>

      {weather.forecast.length > 0 && (
        <div className="flex gap-1 mt-auto pt-2 border-t border-border-default overflow-x-auto">
          {weather.forecast.map((day) => {
            const DayIcon = ICON_MAP[day.icon] || Cloud;
            const dayName = new Date(day.date + 'T12:00:00').toLocaleDateString('en', { weekday: 'short' });
            return (
              <div key={day.date} className="flex flex-col items-center gap-0.5 min-w-[3rem] py-1">
                <span className="text-[10px] text-text-muted">{dayName}</span>
                <DayIcon className="w-4 h-4 text-text-secondary" />
                <span className="text-[10px] text-text-primary font-medium">{Math.round(day.temp_max)}&deg;</span>
                <span className="text-[10px] text-text-muted">{Math.round(day.temp_min)}&deg;</span>
              </div>
            );
          })}
        </div>
      )}

      {/* Open-Meteo is CC-BY 4.0; its geocoding requires the GeoNames credit. */}
      <a
        href="https://open-meteo.com/"
        target="_blank"
        rel="noopener noreferrer"
        className={`text-[10px] text-text-muted hover:underline ${weather.forecast.length > 0 ? '' : 'mt-auto'}`}
      >
        Weather: Open-Meteo.com · Location: GeoNames
      </a>
    </div>
  );
}
