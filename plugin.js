import { jsx, jsxs } from 'react/jsx-runtime';
import { host, atom, useValue, useQuery, queryClient, ROUTES_AREA, SIDEBAR_NAV_AREA, PALETTE_AREA } from '@hermes/plugin-sdk';
import * as sdk from '@hermes/plugin-sdk';

// Routing pattern informed by the MIT-licensed Hermes Session Inbox.
const PATH = '/rail';
const KEY = ['rail', 'timeline'];
const LIMIT = 75;
const stamp = v => {
  if (!v) return 0;
  const n = Number(v);
  return Number.isFinite(n) ? (n < 1e12 ? n * 1000 : n) : Date.parse(v) || 0;
};
const gateway = r => r.mode === 'local' ? 'Local' : r.connectionId || 'Local';
export function timeline(sources) {
  const rows = new Map();
  for (const { route, stored, live, stale } of sources) {
    const active = new Map((live || []).map(s => [s.session_key || s.id, s.status]));
    for (const s of stored || []) {
      if (!s.id || s.archived || s.hidden || s.is_internal_child) continue;
      const key = JSON.stringify([route.connectionId || 'local', route.profile, s.id]);
      const activity = Math.max(stamp(s.last_active), stamp(s.last_activity_at), stamp(s.started_at));
      const state = active.get(s.id);
      const status = stale ? 'Stale' : state === 'waiting' ? 'Needs input' : state === 'working' || state === 'starting' ? 'Working' : !live ? 'Live status unavailable' : '';
      const unread = !stale && s.unread === true;
      const folder = s.git_repo_root || s.cwd || '';
      const row = { key, id: s.id, route, activity, status, unread, folder, title: s.title || s.preview || 'Untitled session', description: s.last_activity_description || '', project: s.project_name || folder.split(/[\\/]/).filter(Boolean).at(-1) || 'No project' };
      if (!rows.has(key) || rows.get(key).activity < activity) rows.set(key, row);
    }
  }
  return [...rows.values()].sort((a, b) => b.activity - a.activity || a.key.localeCompare(b.key));
}
const sessions = x => { if (!Array.isArray(x?.sessions)) throw Error('Session list unavailable'); return x.sessions; };
const routeKey = r => JSON.stringify([r.connectionId, r.profile, r.targetProfile]);
function deadline(promise, ms) {
  let timer;
  const timeout = new Promise((_, reject) => { timer = setTimeout(() => reject(Error('Gateway timed out')), ms); });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}
export async function load(previous = []) {
  const routes = await host.profileRoutes();
  const history = new Map(previous.map(s => [routeKey(s.route), s.stored]));
  const sources = [];
  // Limit fan-out on installations with many profiles.
  for (let i = 0; i < routes.length; i += 4) {
    sources.push(...await Promise.all(routes.slice(i, i + 4).map(async route => {
      const profile = route.targetProfile || route.profile;
      const [stored, live] = await Promise.allSettled([
        deadline(Promise.resolve().then(() => host.listPersistedSessions(route, { profile, limit: LIMIT })).then(sessions), 8000),
        deadline(Promise.resolve().then(() => host.requestProfile(route, 'session.active_list', { profile }, 8000)).then(sessions), 9000),
      ]);
      return { route, stored: stored.value ?? history.get(routeKey(route)), live: live.value, stale: stored.status === 'rejected' };
    })));
  }
  return { sources, rows: timeline(sources) };
}
const muted = { color: 'var(--ui-text-secondary)' };
function ProfileIcon({ route, size }) {
  const { AgentOrb, profileColor, profileColorSoft } = sdk;
  const color = profileColor?.(route.profile) || 'var(--ui-accent)';
  return jsx('span', {
    'aria-hidden': true,
    style: { display: 'inline-grid', placeItems: 'center', width: size, height: size, flex: 'none', borderRadius: '50%', color, background: AgentOrb ? undefined : profileColorSoft?.(color, 22) || 'var(--ui-stroke-secondary)', fontSize: size <= 18 ? 10 : 12, fontWeight: 700 },
    children: AgentOrb
      ? jsx(AgentOrb, { profile: route.profile, connectionId: route.connectionId, size })
      : Array.from(route.profile)[0]?.toUpperCase() || '?',
  });
}
const STATE_BADGES = {
  'Working': { icon: '▶', color: 'var(--ui-success, var(--ui-accent))' },
  'Needs input': { icon: '!', color: 'var(--ui-warning, var(--ui-accent))' },
  'Unread': { icon: '●', color: 'var(--ui-accent)' },
  'Stale': { icon: '↻', color: 'var(--ui-orange, var(--ui-text-secondary))' },
  'Live status unavailable': { icon: '?', color: 'var(--ui-text-secondary)' },
};
function StateBadge({ status }) {
  const { icon, color } = STATE_BADGES[status] || { icon: '·', color: 'var(--ui-text-secondary)' };
  const label = status || 'No live activity';
  return jsxs('span', {
    style: { color, display: 'inline-flex', alignItems: 'center', gap: 5, padding: '1px 6px', marginTop: 3, border: '1px solid var(--ui-stroke-secondary)', borderRadius: 8 },
    children: [jsx('span', { 'aria-hidden': true, children: icon }), label],
  });
}
const rowStyle = { display: 'flex', width: '100%', gap: 18, justifyContent: 'space-between', textAlign: 'left', padding: '10px 4px', borderBottom: '1px solid var(--ui-stroke-secondary)', cursor: 'pointer' };
const time = ms => new Date(ms).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', second: '2-digit' });
function open(row) {
  Promise.resolve().then(() => host.openSession(row.id, { profile: row.route.targetProfile || row.route.profile, route: row.route }))
    .catch(error => host.notify({ kind: 'error', message: `Rail: ${error.message || error}` }));
}
function Rail({ compact = false, excluded, saveExcluded }) {
  const q = useQuery({ queryKey: KEY, queryFn: () => load(queryClient.getQueryData(KEY)?.sources), refetchInterval: 15000, retry: false });
  const hidden = useValue(excluded);
  const profiles = q.data?.sources || [];
  const included = ({ route }) => !hidden.includes(routeKey(route));
  const selected = profiles.filter(included);
  const rows = (q.data?.rows || []).filter(included);
  const down = selected.filter(s => s.stale).map(s => `${s.route.profile} · ${gateway(s.route)}`);
  return jsx('div', { style: { height: '100%', overflowY: 'auto' }, children: jsxs('section', { style: { width: '100%', maxWidth: '960px', marginInline: 'auto', boxSizing: 'border-box', padding: compact ? '8px 12px' : '16px 22px' }, children: [
    jsxs('header', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }, children: [
      jsxs('div', { children: [!compact && jsx('h1', { style: { fontSize: 20, fontWeight: 600 }, children: 'Rail' }), jsx('p', { style: muted, children: compact ? 'Newest first' : 'Session activity · newest first' })] }),
      jsx('button', { type: 'button', disabled: q.isFetching, onClick: () => q.refetch(), children: q.isFetching ? 'Refreshing…' : 'Refresh' }),
    ] }),
    (profiles.length > 0 || hidden.length > 0) && jsxs('div', { role: 'group', 'aria-label': 'Filter by profile', style: { display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 6, marginBottom: 12 }, children: [
      jsx('span', { style: { ...muted, fontSize: 12 }, children: `Profiles ${selected.length}/${profiles.length}` }),
      ...profiles.map(source => {
        const { route } = source;
        const key = routeKey(route);
        const pressed = included(source);
        const label = `${route.profile} · ${gateway(route)}`;
        return jsxs('button', {
          type: 'button', title: label, 'aria-label': label, 'aria-pressed': pressed,
          style: { display: 'inline-grid', placeItems: 'center', position: 'relative', width: 34, height: 34, borderRadius: 8, border: `1px solid var(${pressed ? '--ui-accent' : '--ui-stroke-secondary'})`, cursor: 'pointer' },
          onClick: () => {
            const current = excluded.get();
            saveExcluded(current.includes(key) ? current.filter(id => id !== key) : [...current, key]);
          },
          children: [
            jsx('span', { style: { display: 'inline-flex', opacity: pressed ? 1 : 0.45, filter: pressed ? undefined : 'grayscale(1)' }, children: jsx(ProfileIcon, { route, size: 24 }) }),
            pressed && jsx('span', { 'aria-hidden': true, style: { position: 'absolute', right: -2, bottom: -2, borderRadius: '50%', width: 13, height: 13, fontSize: 9, lineHeight: '13px', textAlign: 'center', background: 'var(--ui-bg, Canvas)', color: 'var(--ui-accent)', boxShadow: '0 0 0 1px var(--ui-accent)' }, children: '✓' }),
          ],
        }, key);
      }),
      hidden.length > 0 && jsx('button', { type: 'button', onClick: () => saveExcluded([]), children: 'Include all' }),
    ] }),
    q.isError && jsx('p', { role: 'status', style: muted, children: q.data ? 'Refresh failed; showing the previous snapshot.' : 'Could not load gateway connections.' }),
    down.length > 0 && jsx('p', { role: 'status', style: muted, children: `Unavailable: ${down.join(', ')}` }),
    !rows.length && !q.isPending && !q.isError && jsx('p', { style: muted, children: profiles.length && !selected.length ? 'Select a profile to see its sessions.' : 'No recent sessions available.' }),
    jsx('ul', { 'aria-label': 'Recent sessions', style: { listStyle: 'none', padding: 0, margin: 0 }, children: rows.map(row => jsx('li', { children: jsxs('button', { type: 'button', style: compact ? { ...rowStyle, flexDirection: 'column', gap: 4 } : rowStyle, onClick: () => open(row), children: [
      jsxs('span', { style: { display: 'grid', gap: 3, minWidth: 0, overflowWrap: 'anywhere' }, children: [
        jsxs('span', { style: { display: 'flex', alignItems: 'flex-start', gap: 6 }, children: [jsx(ProfileIcon, { route: row.route, size: 18 }), jsx('strong', { children: row.title })] }),
        jsx('span', { style: muted, title: row.folder, children: `${row.project} · ${row.route.profile} · ${gateway(row.route)}` }),
        row.description && jsx('span', { style: muted, children: row.description }),
      ] }),
      jsxs('span', { style: { ...muted, flexShrink: 0, textAlign: compact ? 'left' : 'right', fontSize: 12, ...(compact ? { display: 'flex', alignItems: 'baseline', flexWrap: 'wrap', gap: '0 6px' } : {}) }, children: [
        row.activity ? jsx('time', { dateTime: new Date(row.activity).toISOString(), children: time(row.activity) }) : 'Time unknown',
        jsx('span', { style: { display: 'block' }, children: jsx(StateBadge, { status: row.status }) }),
        row.unread && jsx('span', { style: { display: 'block' }, children: jsx(StateBadge, { status: 'Unread' }) }),
      ] }),
    ] }) }, row.key)) }),
  ] }) });
}
export default {
  id: 'rail', name: 'Rail', description: 'A flat, live timeline of sessions across profiles and gateways.',
  register(ctx) {
    const run = () => host.navigate(PATH);
    const filterKey = 'excludedProfiles';
    const saved = ctx.storage.get(filterKey, []);
    const excluded = atom(Array.isArray(saved) ? saved : []);
    const saveExcluded = next => {
      ctx.storage.set(filterKey, next);
      excluded.set(next);
    };
    ctx.register({ id: 'dock', area: 'panes', title: 'Rail', data: { placement: 'right', width: '320px', dock: { pane: 'workspace', pos: 'right' } }, render: () => jsx(Rail, { compact: true, excluded, saveExcluded }) });
    ctx.register({ id: 'page', area: ROUTES_AREA, data: { path: PATH }, render: () => jsx(Rail, { excluded, saveExcluded }) });
    ctx.register({ id: 'nav', area: SIDEBAR_NAV_AREA, data: { path: PATH, label: 'Rail', codicon: 'timeline-view-icon' } });
    ctx.register({ id: 'open', area: PALETTE_AREA, data: { id: 'rail.open', label: 'Open Rail', keywords: ['activity', 'timeline', 'sessions'], run } });
    let pending = false;
    for (const type of ['message.start', 'message.complete', 'session.started', 'session.updated', 'session.closed', 'approval.request', 'approval.settled', 'clarify.request', 'gateway.ready']) {
      ctx.onEvent(type, () => {
        if (pending) return;
        pending = true;
        ctx.setTimeout(() => { pending = false; void queryClient.invalidateQueries({ queryKey: KEY }); }, 3000);
      });
    }
  },
};
