import { useEffect, useState } from 'react';
import { ArrowDown, ArrowUp, ChevronDown, ChevronUp, Minus, Settings } from 'lucide-react';
import { dashboardApi } from '@forge/sdk';
import type { FxRate, FxRateError } from '@forge/sdk';
import { logger } from '../../utils/logger.ts';
import {
  FX_CURRENCIES,
  MAX_FX_CURRENCIES,
  currenciesFromConfig,
  currencyName,
  formatRate,
  fxSeries,
  withCurrencies,
} from './fxRate.ts';

const REFRESH_MS = 60 * 60 * 1000; // the Bank publishes once a business day
const SOURCE_URL = 'https://www.bankofcanada.ca/rates/exchange/daily-exchange-rates/';

interface FxRateWidgetProps {
  config: Record<string, unknown>;
  onConfigChange: (config: Record<string, unknown>) => void;
}

type Entry = FxRate | FxRateError;

function isRate(e: Entry | undefined): e is FxRate {
  return !!e && !('error' in e) && typeof e.rate === 'number';
}

export function FxRateWidget({ config, onConfigChange }: FxRateWidgetProps) {
  const currencies = currenciesFromConfig(config);
  const key = currencies.join(',');
  const [fetched, setFetched] = useState<{ key: string; rates: Entry[] } | null>(null);
  // Rates for another list (before a settings change loads) are not shown.
  const rates = fetched?.key === key ? fetched.rates : null;
  const [error, setError] = useState('');
  const [showSettings, setShowSettings] = useState(false);

  useEffect(() => {
    if (!key) return undefined;
    const load = async () => {
      try {
        const res = await dashboardApi.getFxRates(key.split(',').map(fxSeries));
        setFetched({ key, rates: res.rates });
        setError('');
      } catch (err: unknown) {
        setError(err instanceof Error ? err.message : 'Failed to load exchange rates');
        logger.error('dashboard', 'FX rates fetch failed', err);
      }
    };
    void load();
    const interval = setInterval(load, REFRESH_MS);
    return () => clearInterval(interval);
  }, [key]);

  if (showSettings) {
    return (
      <FxSettings
        initial={currencies}
        onSave={(next) => {
          onConfigChange(withCurrencies(config, next));
          setShowSettings(false);
        }}
        onCancel={() => setShowSettings(false)}
      />
    );
  }

  const settingsButton = (
    <button
      onClick={() => setShowSettings(true)}
      className="p-1 text-text-muted hover:text-text-primary"
      aria-label="Exchange rate settings"
    >
      <Settings className="w-3.5 h-3.5" />
    </button>
  );

  if (currencies.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center h-full gap-2 text-sm text-text-muted text-center">
        <span>No currencies chosen</span>
        <button onClick={() => setShowSettings(true)} className="text-xs text-accent hover:underline">
          Choose currencies
        </button>
      </div>
    );
  }

  if (error && !rates) {
    return (
      <div className="flex flex-col items-center justify-center h-full gap-2 text-sm text-text-muted text-center">
        <span>{error}</span>
        <button onClick={() => setShowSettings(true)} className="text-xs text-accent hover:underline">
          Change currencies
        </button>
      </div>
    );
  }

  if (!rates) {
    return (
      <div className="flex items-center justify-center h-full">
        <div className="w-6 h-6 border-2 border-border-default border-t-accent rounded-full animate-spin" />
      </div>
    );
  }

  const bySeries = new Map(rates.map((r) => [r.series, r]));
  const loaded = currencies.map((c) => bySeries.get(fxSeries(c))).filter(isRate);
  // The latest publication date; rows from another day show their own.
  const date = loaded.reduce((d, r) => (r.date > d ? r.date : d), '');

  return (
    <div className="flex flex-col h-full gap-1">
      <div className="flex items-center justify-between">
        <div className="text-xs text-text-secondary">Against CAD</div>
        {settingsButton}
      </div>
      <table className="w-full text-xs" data-testid="fx-table">
        <tbody>
          {currencies.map((code) => (
            <FxRow key={code} code={code} entry={bySeries.get(fxSeries(code))} latestDate={date} />
          ))}
        </tbody>
      </table>
      <div className="mt-auto flex items-center justify-between text-[10px] text-text-muted">
        <span data-testid="fx-date">{date}</span>
        <a href={SOURCE_URL} target="_blank" rel="noopener noreferrer" className="hover:underline">
          Bank of Canada
        </a>
      </div>
    </div>
  );
}

function FxRow({ code, entry, latestDate }: { code: string; entry: Entry | undefined; latestDate: string }) {
  if (!isRate(entry)) {
    return (
      <tr data-testid={`fx-row-${code}`} className="border-t border-border-default">
        <td className="py-1 text-text-primary" title={currencyName(code)}>1 {code}</td>
        <td className="py-1 text-right text-text-muted">unavailable</td>
      </tr>
    );
  }
  const change = entry.change;
  const TrendIcon = change === null || change === 0 ? Minus : change > 0 ? ArrowUp : ArrowDown;
  const trendClass =
    change === null || change === 0 ? 'text-text-muted' : change > 0 ? 'text-success' : 'text-error';
  return (
    <tr data-testid={`fx-row-${code}`} className="border-t border-border-default">
      <td className="py-1 text-text-primary whitespace-nowrap" title={currencyName(code)}>
        1 {code} = <span className="font-semibold">{formatRate(entry.rate)}</span> CAD
        {entry.date !== latestDate && <span className="ml-1 text-text-muted">({entry.date})</span>}
        {entry.stale && <span className="ml-1 text-warning" title="Source unreachable">(not updated)</span>}
      </td>
      <td className={`py-1 text-right whitespace-nowrap ${trendClass}`} title={entry.previous_date ? `vs ${entry.previous_date}` : undefined}>
        <span className="inline-flex items-center gap-0.5">
          <TrendIcon className="w-3 h-3" />
          {change === null ? '—' : `${change > 0 ? '+' : ''}${formatRate(change)}`}
        </span>
      </td>
    </tr>
  );
}

interface FxSettingsProps {
  initial: string[];
  onSave: (currencies: string[]) => void;
  onCancel: () => void;
}

/** Switch each Bank of Canada currency on or off and order the chosen ones (AC-113). */
function FxSettings({ initial, onSave, onCancel }: FxSettingsProps) {
  const [chosen, setChosen] = useState<string[]>(initial);

  const toggle = (code: string, on: boolean) =>
    setChosen((list) =>
      on ? (list.includes(code) || list.length >= MAX_FX_CURRENCIES ? list : [...list, code])
        : list.filter((c) => c !== code),
    );
  const move = (index: number, by: -1 | 1) =>
    setChosen((list) => {
      const to = index + by;
      if (to < 0 || to >= list.length) return list;
      const next = [...list];
      [next[index], next[to]] = [next[to], next[index]];
      return next;
    });

  // Chosen first, in their order; then the rest in the Bank's order.
  const others = FX_CURRENCIES.map((c) => c.code).filter((c) => !chosen.includes(c));
  const rows = [...chosen, ...others];

  return (
    <div className="flex flex-col gap-2 h-full">
      <div className="text-sm text-text-secondary">Currencies (to CAD)</div>
      <ul className="flex-1 overflow-auto text-xs" aria-label="Currencies">
        {rows.map((code) => {
          const index = chosen.indexOf(code);
          const on = index >= 0;
          return (
            <li key={code} className="flex items-center gap-1 py-0.5">
              <label className="flex flex-1 items-center gap-2 text-text-primary">
                <input type="checkbox" checked={on} onChange={(e) => toggle(code, e.target.checked)} />
                <span className="font-medium">{code}</span>
                <span className="text-text-muted truncate">{currencyName(code)}</span>
              </label>
              {on && (
                <>
                  <button
                    type="button"
                    onClick={() => move(index, -1)}
                    disabled={index === 0}
                    aria-label={`Move ${code} up`}
                    className="p-0.5 text-text-muted hover:text-text-primary disabled:opacity-30"
                  >
                    <ChevronUp className="w-3 h-3" />
                  </button>
                  <button
                    type="button"
                    onClick={() => move(index, 1)}
                    disabled={index === chosen.length - 1}
                    aria-label={`Move ${code} down`}
                    className="p-0.5 text-text-muted hover:text-text-primary disabled:opacity-30"
                  >
                    <ChevronDown className="w-3 h-3" />
                  </button>
                </>
              )}
            </li>
          );
        })}
      </ul>
      <div className="flex gap-3">
        <button onClick={() => onSave(chosen)} className="text-xs text-accent hover:underline">
          Save
        </button>
        <button onClick={onCancel} className="text-xs text-text-muted hover:text-text-primary">
          Cancel
        </button>
      </div>
    </div>
  );
}
