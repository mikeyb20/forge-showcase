import { beforeEach, describe, expect, test, vi } from 'vitest';

const { mockClient } = vi.hoisted(() => ({
  mockClient: { get: vi.fn() },
}));

vi.mock('../configure.ts', () => ({
  getApiClient: () => mockClient,
}));

import { WIDGET_PENDING_RETRIES, dashboardApi, widgetRetryTiming } from './dashboard.ts';
import { ServiceUnavailableError } from '../errors.ts';

beforeEach(() => {
  mockClient.get.mockReset();
  mockClient.get.mockResolvedValue({});
});

describe('dashboardApi widget data', () => {
  test('getFxRate defaults to USD/CAD and encodes the series', async () => {
    await dashboardApi.getFxRate();
    expect(mockClient.get).toHaveBeenLastCalledWith('/api/v1/dashboard/fx?series=FXUSDCAD');
    await dashboardApi.getFxRate('FXEURCAD&x=1');
    expect(mockClient.get).toHaveBeenLastCalledWith('/api/v1/dashboard/fx?series=FXEURCAD%26x%3D1');
  });

  test('AC-111 getFxRates asks for every series in one call', async () => {
    await dashboardApi.getFxRates(['FXUSDCAD', 'FXEURCAD']);
    expect(mockClient.get).toHaveBeenLastCalledWith('/api/v1/dashboard/fx/batch?series=FXUSDCAD,FXEURCAD');
    await dashboardApi.getFxRates(['FXEURCAD&x=1']);
    expect(mockClient.get).toHaveBeenLastCalledWith('/api/v1/dashboard/fx/batch?series=FXEURCAD%26x%3D1');
  });

  test('getFocusProjects hits its endpoint, and the old to-dos alias is gone (M-32)', async () => {
    expect('getTodos' in dashboardApi).toBe(false);
    await dashboardApi.getFocusProjects();
    expect(mockClient.get).toHaveBeenLastCalledWith('/api/v1/dashboard/focus-projects');
  });
});

describe('item 18: a cold lookup answers pending; the SDK asks again', () => {
  const waits: number[] = [];
  beforeEach(() => {
    waits.length = 0;
    vi.spyOn(widgetRetryTiming, 'sleep').mockImplementation(async (ms: number) => { waits.push(ms); });
  });

  test('weather: pending twice, then the data', async () => {
    const data = { current: { temp: 5 }, forecast: [], cached: true };
    mockClient.get
      .mockResolvedValueOnce({ pending: true, retry_after_ms: 1000 })
      .mockResolvedValueOnce({ pending: true })
      .mockResolvedValueOnce(data);
    await expect(dashboardApi.getWeather('Toronto')).resolves.toEqual(data);
    expect(mockClient.get).toHaveBeenCalledTimes(3);
    expect(waits).toEqual([1000, 1000]);
  });

  test('rates: the wait is kept between 100 ms and 2 s', async () => {
    mockClient.get
      .mockResolvedValueOnce({ pending: true, retry_after_ms: 60000 })
      .mockResolvedValueOnce({ pending: true, retry_after_ms: 1 })
      .mockResolvedValueOnce({ rates: [] });
    await expect(dashboardApi.getFxRates(['FXUSDCAD'])).resolves.toEqual({ rates: [] });
    expect(waits).toEqual([2000, 100]);
  });

  test(`gives up after ${WIDGET_PENDING_RETRIES} retries with a 503`, async () => {
    mockClient.get.mockResolvedValue({ pending: true });
    await expect(dashboardApi.getFxRate()).rejects.toBeInstanceOf(ServiceUnavailableError);
    expect(mockClient.get).toHaveBeenCalledTimes(WIDGET_PENDING_RETRIES + 1);
  });
});
