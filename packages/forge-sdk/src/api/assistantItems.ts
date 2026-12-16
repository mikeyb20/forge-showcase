import type { AssistantReply } from '../types/assistant.ts';
import { formatBytes } from '../core/byteSize.ts';

/** One row to show under an assistant reply. `route` is a web-style in-app path. */
export interface AssistantItem {
  title: string;
  subtitle?: string | undefined;
  route?: string | undefined;
}

const MAX_ITEMS = 8;
/** Lists the user asked for in full: to-dos and projects. */
const MAX_TODO_ITEMS = 50;
const MAX_PROJECT_ITEMS = 30;
const MAX_NOTE_RESULTS = 10;
/** The storage map has at most 50 entries; a "no match" reply lists them all. */
const MAX_STORAGE_MAP_ITEMS = 50;

function rec(v: unknown): Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
}

function list(v: unknown): Record<string, unknown>[] {
  return Array.isArray(v) ? v.map(rec) : [];
}

function str(v: unknown): string | undefined {
  return typeof v === 'string' && v.length > 0 ? v : undefined;
}

function num(v: unknown): number | undefined {
  return typeof v === 'number' && Number.isFinite(v) ? v : undefined;
}

function when(iso: unknown, allDay = false): string | undefined {
  const s = str(iso);
  if (!s) return undefined;
  const d = new Date(s);
  if (Number.isNaN(d.getTime())) return undefined;
  return allDay
    ? d.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' })
    : d.toLocaleString(undefined, {
        weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit',
      });
}

function route(prefix: string, id: unknown): string | undefined {
  const n = num(id);
  return n === undefined ? undefined : `${prefix}/${n}`;
}

/** Only same-app paths are followed (notification target_url comes from the server). */
function safeRoute(v: unknown): string | undefined {
  const s = str(v);
  return s && s.startsWith('/') && !s.startsWith('//') ? s : undefined;
}

const searchSections: Record<string, (r: Record<string, unknown>) => AssistantItem | null> = {
  notes: (r) => ({ title: str(r.title) ?? 'Untitled note', subtitle: 'Note', route: route('/notes', r.id) }),
  files: (r) => ({ title: str(r.filename) ?? 'File', subtitle: 'File', route: '/files' }),
  projects: (r) => ({ title: str(r.title) ?? 'Project', subtitle: 'Project', route: route('/projects', r.id) }),
  messages: (r) => ({
    title: str(r.content) ?? 'Message',
    subtitle: str(r.sender_username) ? `Message from ${str(r.sender_username)}` : 'Message',
    route: route('/chat', r.channel_id),
  }),
  users: (r) => {
    const username = str(r.username);
    if (!username) return null;
    return { title: str(r.display_name) ?? username, subtitle: `@${username}`, route: `/u/${username}` };
  },
};

function pct(v: unknown): string {
  const n = num(v);
  return n === undefined ? '?' : `${Math.round(n)}%`;
}

function uptime(seconds: number): string {
  const d = Math.floor(seconds / 86400);
  const h = Math.floor((seconds % 86400) / 3600);
  return d > 0 ? `${d}d ${h}h` : `${h}h ${Math.floor((seconds % 3600) / 60)}m`;
}

function backupItem(b: Record<string, unknown>): AssistantItem {
  const last = when(b.last_success);
  return {
    title: last ? `Last good backup ${last}` : 'No backup recorded',
    subtitle: b.overdue === true ? 'Overdue (over 26 hours)' : 'On time',
  };
}

/** widget_data (fix list 5): the same figures the dashboard widget shows. */
function widgetItems(d: Record<string, unknown>): AssistantItem[] {
  const items: AssistantItem[] = [];
  // Item 18: not cached yet; fillPendingWidget fetches it for the card.
  if (d.pending === true) {
    return [{ title: d.widget === 'weather' ? 'Fetching the weather…' : 'Fetching the rates…' }];
  }
  switch (d.widget) {
    case 'weather': {
      const w = rec(d.weather);
      const cur = rec(w.current);
      const unit = d.units === 'imperial' ? '°F' : '°C';
      const temp = num(cur.temp);
      if (temp !== undefined) {
        const feels = num(cur.feels_like);
        items.push({
          title: `${Math.round(temp)}${unit} ${str(cur.conditions) ?? ''}`.trim(),
          subtitle: [str(cur.location), feels !== undefined ? `feels like ${Math.round(feels)}${unit}` : undefined]
            .filter(Boolean).join(' · ') || undefined,
        });
      }
      for (const day of list(w.forecast).slice(0, 5)) {
        const lo = num(day.temp_min);
        const hi = num(day.temp_max);
        items.push({
          title: `${str(day.date) ?? ''} ${str(day.conditions) ?? ''}`.trim(),
          subtitle: lo !== undefined && hi !== undefined ? `${Math.round(lo)}${unit} to ${Math.round(hi)}${unit}` : undefined,
        });
      }
      return items;
    }
    case 'system': {
      const st = rec(d.stats);
      items.push({ title: `CPU ${pct(st.cpu_percent)}`, subtitle: 'Processor' });
      const mu = num(st.memory_used_bytes);
      const mt = num(st.memory_total_bytes);
      items.push({
        title: `Memory ${pct(st.memory_percent)}`,
        subtitle: mu !== undefined && mt ? `${formatBytes(mu)} of ${formatBytes(mt)}` : undefined,
      });
      const du = num(st.disk_used_bytes);
      const dt = num(st.disk_total_bytes);
      items.push({
        title: `Disk ${pct(st.disk_percent)}`,
        subtitle: du !== undefined && dt ? `${formatBytes(du)} of ${formatBytes(dt)}` : undefined,
      });
      const up = num(st.uptime_seconds);
      if (up !== undefined) items.push({ title: `Up ${uptime(up)}`, subtitle: 'Server uptime' });
      return items;
    }
    case 'rates':
      for (const r of list(d.rates)) {
        const series = str(r.series) ?? '';
        const code = /^FX([A-Z]{3})CAD$/.exec(series)?.[1] ?? series;
        const rate = num(r.rate);
        items.push(
          rate === undefined
            ? { title: `${code}: unavailable`, subtitle: str(r.error) }
            : {
                title: `1 ${code} = ${Math.abs(rate) >= 1 ? rate.toFixed(4) : rate.toPrecision(4)} CAD`,
                subtitle: [str(r.date), r.stale === true ? 'last known rate' : undefined].filter(Boolean).join(' · ') || undefined,
              },
        );
      }
      return items.slice(0, 24);
    case 'backup':
      return [backupItem(rec(d.backup))];
    default:
      return items;
  }
}

/** Turn a reply's structured data into rows (lists of notes, events, results...). */
export function assistantItems(reply: AssistantReply): AssistantItem[] {
  const d = rec(reply.data);
  const items: AssistantItem[] = [];
  switch (d.kind) {
    case 'events':
      for (const e of list(rec(d.events).instances)) {
        items.push({
          title: str(e.title) ?? 'Event',
          subtitle: when(e.start_utc, e.all_day === true),
          route: route('/calendar', e.event_id),
        });
      }
      break;
    case 'notes':
      for (const n of list(rec(d.notes).notes)) {
        items.push({ title: str(n.title) ?? 'Untitled note', route: route('/notes', n.id) });
      }
      break;
    case 'notifications':
      for (const n of list(rec(d.notifications).notifications)) {
        items.push({
          title: str(n.title) ?? 'Notification',
          subtitle: str(n.body),
          route: safeRoute(n.target_url),
        });
      }
      break;
    case 'files':
      for (const f of list(rec(d.files).files)) {
        items.push({ title: str(f.filename) ?? 'File', subtitle: when(f.created_at), route: '/files' });
      }
      break;
    case 'search': {
      const results = rec(d.results);
      for (const [section, toItem] of Object.entries(searchSections)) {
        for (const r of list(results[section])) {
          const item = toItem(r);
          if (item) items.push(item);
        }
      }
      break;
    }
    case 'note_created': {
      const n = rec(d.note);
      items.push({ title: str(n.title) ?? 'Note', subtitle: 'New note', route: route('/notes', n.id) });
      break;
    }
    case 'event_created': {
      const e = rec(d.event);
      items.push({
        title: str(e.title) ?? 'Event',
        subtitle: str(e.start_local)?.replace('T', ' ').slice(0, 16),
        route: route('/calendar', e.id),
      });
      break;
    }
    // ─── M-26 skills: hub text lives here, in data, never in the message (AC-202) ───
    case 'todos':
      for (const t of list(d.items)) {
        items.push({ title: str(t.text) ?? 'To-do', subtitle: t.stale === true ? 'Stale' : undefined, route: '/' });
      }
      return items.slice(0, MAX_TODO_ITEMS);
    case 'todo_confirm':
    case 'todo_added':
    case 'todo_done': {
      const t = rec(d.todo);
      const count = num(t.done_count);
      items.push({
        title: str(t.text) ?? 'To-do',
        subtitle: d.kind === 'todo_done' && count ? `Done ${count} ${count === 1 ? 'time' : 'times'}` : 'To-do',
      });
      break;
    }
    case 'play': {
      const tracks = list(d.tracks);
      items.push({
        title: str(d.name) ?? 'Music',
        subtitle: `${tracks.length} ${tracks.length === 1 ? 'track' : 'tracks'}`,
        route: '/music',
      });
      break;
    }
    case 'projects':
      for (const p of list(d.focus)) {
        const age = num(p.note_age_days);
        const parts = [str(p.status), str(p.maturity), str(p.next_step) && `next: ${str(p.next_step)}`,
          age !== undefined ? `note ${age === 0 ? 'today' : `${age}d old`}` : undefined]
          .filter((x): x is string => typeof x === 'string' && x.length > 0);
        items.push({ title: str(p.name) ?? 'Project', subtitle: parts.join(' · ') || 'Focus project' });
      }
      for (const p of list(d.projects)) {
        items.push({ title: str(p.title) ?? 'Project', subtitle: str(p.status) ?? 'Project', route: route('/projects', p.id) });
      }
      return items.slice(0, MAX_PROJECT_ITEMS);
    case 'storage': {
      const own = rec(d.own);
      const used = num(own.used_bytes);
      const quota = num(own.quota_bytes);
      if (used !== undefined) {
        items.push({
          title: quota ? `${formatBytes(used)} of ${formatBytes(quota)}` : formatBytes(used),
          subtitle: 'Your storage',
        });
      }
      const drive = rec(d.drive);
      const dUsed = num(drive.used_bytes);
      const dTotal = num(drive.total_bytes);
      if (dUsed !== undefined && dTotal) {
        items.push({
          title: `${formatBytes(dUsed)} of ${formatBytes(dTotal)} (${num(drive.percent) ?? 0}%)`,
          subtitle: 'Storage drive',
        });
      }
      if (Object.keys(rec(d.backup)).length > 0) items.push(backupItem(rec(d.backup)));
      const pointers = rec(d.pointers);
      const lib = rec(pointers.library);
      if (safeRoute(lib.path)) items.push({ title: 'Library', subtitle: 'Offline library', route: safeRoute(lib.path) });
      if (str(pointers.backups)) items.push({ title: str(pointers.backups)! });
      break;
    }
    // ─── Fix list 5 ───
    case 'note_search':
      for (const n of list(d.notes)) {
        const url = str(n.url);
        items.push({
          title: str(n.title) ?? 'Untitled note',
          // Bookmarks show their link; other kinds the start of the body.
          subtitle: n.kind === 'bookmark' && url ? url : str(n.snippet),
          route: route('/notes', n.id),
        });
      }
      return items.slice(0, MAX_NOTE_RESULTS);
    case 'storage_map':
      for (const e of list(d.entries)) {
        const path = str(e.path);
        if (!path) continue;
        const note = str(e.note);
        items.push({ title: `${str(e.name) ?? 'Location'}: ${path}`, subtitle: note });
      }
      return items.slice(0, MAX_STORAGE_MAP_ITEMS);
    case 'widget':
      return widgetItems(d);
    case 'help': {
      // One plain line per skill group (fix list 38); older servers sent skills[].description.
      const groups = list(d.groups);
      if (groups.length > 0) {
        for (const g of groups) {
          const summary = str(g.summary);
          if (summary) items.push({ title: summary });
        }
        return items;
      }
      for (const s of list(d.skills)) {
        const desc = str(s.description);
        if (desc) items.push({ title: desc });
      }
      return items;
    }
    default:
      break;
  }
  return items.slice(0, MAX_ITEMS);
}
