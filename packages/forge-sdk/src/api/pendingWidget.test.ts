import { beforeEach, describe, expect, test, vi } from 'vitest';

const { getWeather, getFxRates } = vi.hoisted(() => ({ getWeather: vi.fn(), getFxRates: vi.fn() }));
vi.mock('./dashboard.ts', () => ({ dashboardApi: { getWeather, getFxRates } }));

import { fillPendingWidget } from './pendingWidget.ts';
import { assistantItems } from './assistantItems.ts';
import type { AssistantReply } from '../types/assistant.ts';

function reply(data: AssistantReply['data']): AssistantReply {
  return {
    status: 'done', skill: 'widget_data', tier: 'read', message: 'Still fetching…', data,
    page: null, confirmToken: null, model: null, provider: null, fellBack: false, requestId: null,
  } as unknown as AssistantReply;
}

beforeEach(() => {
  getWeather.mockReset();
  getFxRates.mockReset();
});

describe('item 18: pending widget replies', () => {
  test('a pending weather card says it is fetching, then fills from the dashboard route', async () => {
    const r = reply({ kind: 'widget', widget: 'weather', pending: true, location: 'Toronto', units: 'imperial' });
    expect(assistantItems(r)).toEqual([{ title: 'Fetching the weather…' }]);
    getWeather.mockResolvedValue({ current: { temp: 41, conditions: 'Clear' }, forecast: [], cached: true });
    const filled = await fillPendingWidget(r);
    expect(getWeather).toHaveBeenCalledWith('Toronto', 'imperial');
    expect(filled?.data).toEqual({
      kind: 'widget', widget: 'weather', location: 'Toronto', units: 'imperial',
      weather: { current: { temp: 41, conditions: 'Clear' }, forecast: [], cached: true },
    });
    expect(assistantItems(filled!)[0]!.title).toBe('41°F Clear');
  });

  test('a pending rates card fills from the batch route', async () => {
    const r = reply({ kind: 'widget', widget: 'rates', pending: true, series: ['FXUSDCAD', 7, 'FXEURCAD'] });
    expect(assistantItems(r)).toEqual([{ title: 'Fetching the rates…' }]);
    getFxRates.mockResolvedValue({ rates: [{ series: 'FXUSDCAD', rate: 1.39 }] });
    const filled = await fillPendingWidget(r);
    expect(getFxRates).toHaveBeenCalledWith(['FXUSDCAD', 'FXEURCAD']);
    expect(filled?.data?.rates).toEqual([{ series: 'FXUSDCAD', rate: 1.39 }]);
    expect(filled?.data?.pending).toBeUndefined();
  });

  test('anything else is left alone', async () => {
    expect(await fillPendingWidget(reply({ kind: 'widget', widget: 'weather', weather: {} }))).toBeNull();
    expect(await fillPendingWidget(reply({ kind: 'widget', widget: 'weather', pending: true }))).toBeNull();
    expect(await fillPendingWidget(reply({ kind: 'widget', widget: 'rates', pending: true, series: [] }))).toBeNull();
    expect(await fillPendingWidget(reply({ kind: 'navigate', pending: true }))).toBeNull();
    expect(await fillPendingWidget(reply(null))).toBeNull();
    expect(getWeather).not.toHaveBeenCalled();
    expect(getFxRates).not.toHaveBeenCalled();
  });
});
