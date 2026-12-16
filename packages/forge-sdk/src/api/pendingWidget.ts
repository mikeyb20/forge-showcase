import { dashboardApi } from './dashboard.ts';
import type { AssistantData, AssistantReply } from '../types/assistant.ts';

/**
 * Fix-list item 18: the assistant's widget skills never wait on the weather or the Bank of
 * Canada. When nothing is cached yet the reply is `{kind: "widget", widget, pending: true}`
 * (with `location`/`units` or `series`), and the card fetches the data itself from the
 * dashboard route, which retries while the server's worker is still fetching.
 *
 * Returns the reply with the data filled in (no `pending`), or null when the reply isn't a
 * pending widget. Throws what the dashboard route throws.
 */
export async function fillPendingWidget(reply: AssistantReply): Promise<AssistantReply | null> {
  const d = reply.data;
  if (!d || d.kind !== 'widget' || d.pending !== true) return null;
  const rest: AssistantData = { ...d };
  delete rest.pending;
  if (d.widget === 'weather' && typeof d.location === 'string' && d.location) {
    const units = d.units === 'imperial' ? 'imperial' : 'metric';
    const weather = await dashboardApi.getWeather(d.location, units);
    return { ...reply, data: { ...rest, weather } };
  }
  if (d.widget === 'rates' && Array.isArray(d.series)) {
    const series = d.series.filter((s): s is string => typeof s === 'string');
    if (series.length === 0) return null;
    const res = await dashboardApi.getFxRates(series);
    return { ...reply, data: { ...rest, rates: res.rates } };
  }
  return null;
}
