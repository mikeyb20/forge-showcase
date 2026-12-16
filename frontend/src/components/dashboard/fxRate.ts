/** Currencies the Bank of Canada publishes daily against CAD (its daily
 *  table, read 2026-11-20); each maps to the Valet series FX{code}CAD. */
export const FX_CURRENCIES: readonly { code: string; name: string }[] = [
  { code: 'AUD', name: 'Australian dollar' },
  { code: 'BRL', name: 'Brazilian real' },
  { code: 'CNY', name: 'Chinese renminbi' },
  { code: 'EUR', name: 'Euro' },
  { code: 'HKD', name: 'Hong Kong dollar' },
  { code: 'INR', name: 'Indian rupee' },
  { code: 'IDR', name: 'Indonesian rupiah' },
  { code: 'JPY', name: 'Japanese yen' },
  { code: 'MYR', name: 'Malaysian ringgit' },
  { code: 'MXN', name: 'Mexican peso' },
  { code: 'NZD', name: 'New Zealand dollar' },
  { code: 'NOK', name: 'Norwegian krone' },
  { code: 'PEN', name: 'Peruvian new sol' },
  { code: 'PLN', name: 'Polish zloty' },
  { code: 'SGD', name: 'Singapore dollar' },
  { code: 'ZAR', name: 'South African rand' },
  { code: 'KRW', name: 'South Korean won' },
  { code: 'SEK', name: 'Swedish krona' },
  { code: 'CHF', name: 'Swiss franc' },
  { code: 'TWD', name: 'Taiwanese dollar' },
  { code: 'THB', name: 'Thai baht' },
  { code: 'TRY', name: 'Turkish lira' },
  { code: 'GBP', name: 'UK pound sterling' },
  { code: 'USD', name: 'US dollar' },
];

/** What a new widget shows (AC-112). */
export const DEFAULT_FX_CURRENCIES: readonly string[] = ['USD', 'EUR', 'GBP', 'CHF', 'JPY', 'CNY', 'AUD'];

/** The server takes at most this many series per batch. */
export const MAX_FX_CURRENCIES = 24;

const CODE_RE = /^[A-Z]{3}$/;

export function fxSeries(code: string): string {
  return `FX${code}CAD`;
}

export function currencyName(code: string): string {
  return FX_CURRENCIES.find((c) => c.code === code)?.name ?? code;
}

/** 1.395 → "1.3950"; small rates such as JPY keep 4 significant digits. */
export function formatRate(value: number): string {
  return Math.abs(value) >= 1 ? value.toFixed(4) : value.toPrecision(4);
}

/** The widget's currency list: `currencies` when set (may be empty), else an
 *  old single-pair `series` as a one-item list (AC-114), else the defaults. */
export function currenciesFromConfig(config: Record<string, unknown>): string[] {
  const list = config.currencies;
  if (Array.isArray(list)) {
    const out: string[] = [];
    for (const c of list) {
      if (typeof c === 'string' && CODE_RE.test(c) && !out.includes(c)) out.push(c);
    }
    return out.slice(0, MAX_FX_CURRENCIES);
  }
  const s = config.series;
  if (typeof s === 'string' && /^FX[A-Z]{3}CAD$/.test(s)) return [s.slice(2, 5)];
  return [...DEFAULT_FX_CURRENCIES];
}

/** New config with the list saved as `currencies`; an old `series` key is dropped. */
export function withCurrencies(config: Record<string, unknown>, currencies: string[]): Record<string, unknown> {
  const next: Record<string, unknown> = { ...config, currencies };
  delete next.series;
  return next;
}
