import { beforeEach, describe, expect, test, vi } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { dashboardApi } from '@forge/sdk';
import type { FxRate, FxRateError } from '@forge/sdk';
import { FxRateWidget } from './FxRateWidget.tsx';
import {
  DEFAULT_FX_CURRENCIES,
  FX_CURRENCIES,
  currenciesFromConfig,
  formatRate,
  withCurrencies,
} from './fxRate.ts';

vi.mock('@forge/sdk', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@forge/sdk')>()),
  dashboardApi: { getFxRates: vi.fn() },
}));

const mockApi = vi.mocked(dashboardApi);

function rate(code: string, over: Partial<FxRate> = {}): FxRate {
  return {
    series: `FX${code}CAD`, base: code, quote: 'CAD', rate: 1.395, date: '2026-12-04',
    previous_rate: 1.3975, previous_date: '2026-12-03', change: -0.0025,
    source: 'Bank of Canada', stale: false, ...over,
  };
}

/** Answers every requested series, with the given overrides per code. */
function answer(over: Record<string, Partial<FxRate> | 'error'> = {}) {
  mockApi.getFxRates.mockImplementation(async (series: string[]) => ({
    rates: series.map((s): FxRate | FxRateError => {
      const code = s.slice(2, 5);
      const o = over[code];
      return o === 'error' ? { series: s, error: 'Could not reach the Bank of Canada' } : rate(code, o);
    }),
  }));
}

function rowOf(code: string) {
  return screen.getByTestId(`fx-row-${code}`);
}

describe('FxRateWidget', () => {
  beforeEach(() => vi.clearAllMocks());

  test('formatRate keeps 4 decimals, or 4 significant digits under 1', () => {
    expect(formatRate(1.395)).toBe('1.3950');
    expect(formatRate(0.0095123)).toBe('0.009512');
    expect(formatRate(-0.0025)).toBe('-0.002500');
  });

  test('AC-113 the list holds the 24 Bank of Canada daily currencies', () => {
    const codes = FX_CURRENCIES.map((c) => c.code);
    expect(codes).toHaveLength(24);
    expect(new Set(codes).size).toBe(24);
    for (const c of ['AUD', 'BRL', 'CNY', 'EUR', 'HKD', 'INR', 'IDR', 'JPY', 'MYR', 'MXN', 'NZD', 'NOK',
                     'PEN', 'PLN', 'SGD', 'ZAR', 'KRW', 'SEK', 'CHF', 'TWD', 'THB', 'TRY', 'GBP', 'USD']) {
      expect(codes).toContain(c);
    }
    expect(FX_CURRENCIES.every((c) => c.name.length > 0)).toBe(true);
  });

  test('AC-111 lists several currencies as "1 unit in CAD" with change, date and source', async () => {
    answer({ EUR: { rate: 1.61, change: 0.012, previous_date: '2026-12-03' }, JPY: { rate: 0.0093, change: null } });
    render(<FxRateWidget config={{ currencies: ['USD', 'EUR', 'JPY'] }} onConfigChange={vi.fn()} />);
    expect(await screen.findByTestId('fx-table')).toBeInTheDocument();
    expect(mockApi.getFxRates).toHaveBeenCalledTimes(1);
    expect(mockApi.getFxRates).toHaveBeenCalledWith(['FXUSDCAD', 'FXEURCAD', 'FXJPYCAD']);

    expect(rowOf('USD')).toHaveTextContent('1 USD = 1.3950 CAD');
    expect(rowOf('USD')).toHaveTextContent('-0.002500');
    expect(rowOf('EUR')).toHaveTextContent('1 EUR = 1.6100 CAD');
    expect(rowOf('EUR')).toHaveTextContent('+0.01200');
    expect(rowOf('JPY')).toHaveTextContent('1 JPY = 0.009300 CAD');
    expect(rowOf('JPY')).toHaveTextContent('—');
    // Rows follow the configured order.
    const rows = within(screen.getByTestId('fx-table')).getAllByRole('row');
    expect(rows.map((r) => r.getAttribute('data-testid'))).toEqual(['fx-row-USD', 'fx-row-EUR', 'fx-row-JPY']);

    expect(screen.getByTestId('fx-date')).toHaveTextContent('2026-12-04');
    expect(screen.getByRole('link', { name: 'Bank of Canada' })).toHaveAttribute(
      'href', 'https://www.bankofcanada.ca/rates/exchange/daily-exchange-rates/');
    expect(screen.queryByText('(not updated)')).not.toBeInTheDocument();
  });

  test('AC-111 a stale row is labelled and a row from another day shows its date', async () => {
    answer({ EUR: { stale: true }, GBP: { date: '2026-12-03' } });
    render(<FxRateWidget config={{ currencies: ['USD', 'EUR', 'GBP'] }} onConfigChange={vi.fn()} />);
    await screen.findByTestId('fx-table');
    expect(within(rowOf('EUR')).getByText('(not updated)')).toBeInTheDocument();
    expect(rowOf('GBP')).toHaveTextContent('(2026-12-03)');
    expect(rowOf('USD')).not.toHaveTextContent('2026-12');
  });

  test('AC-112 a new widget shows USD, EUR, GBP, CHF, JPY, CNY, AUD', async () => {
    answer();
    render(<FxRateWidget config={{}} onConfigChange={vi.fn()} />);
    await screen.findByTestId('fx-table');
    expect(DEFAULT_FX_CURRENCIES).toEqual(['USD', 'EUR', 'GBP', 'CHF', 'JPY', 'CNY', 'AUD']);
    expect(mockApi.getFxRates).toHaveBeenCalledWith(
      ['FXUSDCAD', 'FXEURCAD', 'FXGBPCAD', 'FXCHFCAD', 'FXJPYCAD', 'FXCNYCAD', 'FXAUDCAD']);
    const rows = within(screen.getByTestId('fx-table')).getAllByRole('row');
    expect(rows).toHaveLength(7);
  });

  test('AC-113 settings switch currencies on and off and re-order them', async () => {
    answer();
    const onConfigChange = vi.fn();
    render(<FxRateWidget config={{ currencies: ['USD', 'EUR'], other: 1 }} onConfigChange={onConfigChange} />);
    await screen.findByTestId('fx-table');
    fireEvent.click(screen.getByLabelText('Exchange rate settings'));

    // Every Bank of Canada currency can be switched.
    const list = screen.getByRole('list', { name: 'Currencies' });
    expect(within(list).getAllByRole('checkbox')).toHaveLength(24);

    fireEvent.click(screen.getByRole('checkbox', { name: /^CHF/ }));   // on, added last
    fireEvent.click(screen.getByRole('checkbox', { name: /^USD/ }));   // off
    fireEvent.click(screen.getByLabelText('Move CHF up'));
    expect(screen.getByLabelText('Move CHF up')).toBeDisabled();
    fireEvent.click(screen.getByRole('checkbox', { name: /^SEK/ }));
    fireEvent.click(screen.getByLabelText('Move SEK up'));
    fireEvent.click(screen.getByLabelText('Move CHF down'));
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(onConfigChange).toHaveBeenCalledWith({ currencies: ['SEK', 'CHF', 'EUR'], other: 1 });
  });

  test('AC-113 cancel keeps the list', async () => {
    answer();
    const onConfigChange = vi.fn();
    render(<FxRateWidget config={{ currencies: ['USD'] }} onConfigChange={onConfigChange} />);
    await screen.findByTestId('fx-table');
    fireEvent.click(screen.getByLabelText('Exchange rate settings'));
    fireEvent.click(screen.getByRole('checkbox', { name: /^USD/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(onConfigChange).not.toHaveBeenCalled();
    expect(rowOf('USD')).toBeInTheDocument();
  });

  test('AC-114 an old single-pair widget keeps working as a one-item list', async () => {
    answer({ EUR: { rate: 1.61 } });
    const onConfigChange = vi.fn();
    render(<FxRateWidget config={{ series: 'FXEURCAD' }} onConfigChange={onConfigChange} />);
    await screen.findByTestId('fx-table');
    expect(mockApi.getFxRates).toHaveBeenCalledWith(['FXEURCAD']);
    expect(rowOf('EUR')).toHaveTextContent('1 EUR = 1.6100 CAD');
    expect(within(screen.getByTestId('fx-table')).getAllByRole('row')).toHaveLength(1);

    // Saving settings moves it to the new shape.
    fireEvent.click(screen.getByLabelText('Exchange rate settings'));
    fireEvent.click(screen.getByRole('checkbox', { name: /^USD/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(onConfigChange).toHaveBeenCalledWith({ currencies: ['EUR', 'USD'] });
  });

  test('AC-114 config reading: currencies win, then series, then the defaults', () => {
    expect(currenciesFromConfig({ currencies: ['GBP', 'GBP', 'bad', 7, 'USD'], series: 'FXEURCAD' }))
      .toEqual(['GBP', 'USD']);
    expect(currenciesFromConfig({ currencies: [] })).toEqual([]);
    expect(currenciesFromConfig({ series: 'FXJPYCAD' })).toEqual(['JPY']);
    expect(currenciesFromConfig({ series: 'bogus' })).toEqual([...DEFAULT_FX_CURRENCIES]);
    expect(withCurrencies({ series: 'FXJPYCAD', x: 1 }, ['JPY'])).toEqual({ currencies: ['JPY'], x: 1 });
  });

  test('AC-115 one failed currency says "unavailable"; the others still show', async () => {
    answer({ GBP: 'error' });
    render(<FxRateWidget config={{ currencies: ['USD', 'GBP', 'EUR'] }} onConfigChange={vi.fn()} />);
    await screen.findByTestId('fx-table');
    expect(rowOf('GBP')).toHaveTextContent('1 GBP');
    expect(rowOf('GBP')).toHaveTextContent('unavailable');
    expect(rowOf('USD')).toHaveTextContent('1 USD = 1.3950 CAD');
    expect(rowOf('EUR')).toHaveTextContent('1 EUR = 1.3950 CAD');
  });

  test('AC-115 a currency missing from the reply also says "unavailable"', async () => {
    mockApi.getFxRates.mockResolvedValue({ rates: [rate('USD')] });
    render(<FxRateWidget config={{ currencies: ['USD', 'CHF'] }} onConfigChange={vi.fn()} />);
    await screen.findByTestId('fx-table');
    expect(rowOf('CHF')).toHaveTextContent('unavailable');
  });

  test('whole request failing with nothing loaded shows the error', async () => {
    mockApi.getFxRates.mockRejectedValue(new Error('Could not reach the server'));
    render(<FxRateWidget config={{}} onConfigChange={vi.fn()} />);
    expect(await screen.findByText('Could not reach the server')).toBeInTheDocument();
  });

  test('an empty list asks for currencies and makes no request', () => {
    render(<FxRateWidget config={{ currencies: [] }} onConfigChange={vi.fn()} />);
    expect(screen.getByText('No currencies chosen')).toBeInTheDocument();
    expect(mockApi.getFxRates).not.toHaveBeenCalled();
  });
});
