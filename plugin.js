import { jsx, jsxs } from 'react/jsx-runtime';
import { host, atom, useValue, useQuery, queryClient, ROUTES_AREA, SIDEBAR_NAV_AREA, PALETTE_AREA, KEYBINDS_AREA } from '@hermes/plugin-sdk';
import * as sdk from '@hermes/plugin-sdk';

// Routing pattern informed by the MIT-licensed Hermes Session Inbox.
const PATH = '/rail';
const NAME = 'Speed Rail';
const FOCUS_LABEL = `Focus ${NAME}`;
const DOCK_ID = 'rail:dock';
const KEY = ['rail', 'timeline'];
const LIMIT = 75;
const CACHE_PROBE_LIMIT = 8;
const PROFILE_ICON_SIZE = 24;
const TITLE_GAP = 9;
const TITLE_NUDGE = 1;
const STATUS_INSET = 18;
const BACKGROUND = 'Background task running';
const stamp = v => {
  if (!v) return 0;
  const n = Number(v);
  return Number.isFinite(n) ? (n < 1e12 ? n * 1000 : n) : Date.parse(v) || 0;
};
const gateway = (r, labels) => labels?.get(r.connectionId) || (r.mode === 'local' ? 'Local' : r.connectionId || 'Local');
const activityFor = s => Math.max(stamp(s.last_active), stamp(s.last_activity_at), stamp(s.started_at));
const visibleSession = s => Boolean(s.id && !s.archived && !s.hidden && !s.is_internal_child && s.end_reason !== 'cron_suppressed');
export function timeline(sources) {
  const rows = new Map();
  for (const { route, stored, live, stale, background, cacheDeadlines } of sources) {
    const active = new Map((live || []).map(s => [s.session_key || s.id, s.status]));
    for (const s of stored || []) {
      if (!visibleSession(s)) continue;
      const key = JSON.stringify([route.connectionId || 'local', route.profile, s.id]);
      const activity = activityFor(s);
      const state = active.get(s.id);
      const status = stale ? 'Stale' : state === 'waiting' ? 'Needs input' : state === 'working' || state === 'starting' ? 'Working' : background?.has(s.id) ? BACKGROUND : !live ? 'Live status unavailable' : '';
      const unread = !stale && s.unread === true;
      const folder = s.git_repo_root || s.cwd || '';
      const row = { key, id: s.id, route, activity, status, unread, folder, title: s.title || s.preview || 'Untitled session', project: s.project_name || folder.split(/[\\/]/).filter(Boolean).at(-1) || 'No project' };
      row.cacheWarmUntil = cacheDeadlines?.get(s.id);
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
async function loadCacheDeadlines(route, profile, stored, live) {
  const result = new Map();
  const runtimeIds = new Map((live || []).map(s => [s.session_key || s.id, s.id]));
  const recent = (stored || []).filter(visibleSession)
    .sort((a, b) => activityFor(b) - activityFor(a)).slice(0, CACHE_PROBE_LIMIT);
  const until = Date.now() + 2000;
  for (let i = 0; i < recent.length && Date.now() < until; i += 4) {
    await Promise.allSettled(recent.slice(i, i + 4).map(async s => {
      const runtimeId = runtimeIds.get(s.id);
      const request = (method, params) => {
        const ms = Math.max(1, until - Date.now());
        return deadline(Promise.resolve().then(() => host.requestProfile(route, method, params, ms)), ms);
      };
      const stats = await request('session.stats', { session_id: runtimeId || s.id, profile }).catch(() =>
        runtimeId && Date.now() < until ? request('session.usage', { session_id: runtimeId }) : undefined);
      const warmUntil = stats?.prompt_cache_warm_until ?? stats?.cache_warm_until;
      if (Number.isFinite(warmUntil) && warmUntil >= 0) result.set(s.id, warmUntil);
    }));
  }
  return result;
}
export async function load(previous = [], previousLabels = new Map()) {
  const labels = deadline(Promise.resolve().then(() => host.connections?.()), 2000)
    .then(connections => Array.isArray(connections)
      ? new Map(connections.filter(c => c?.id && typeof c.label === 'string' && c.label.trim()).map(c => [c.id, c.label.trim()]))
      : previousLabels)
    .catch(() => previousLabels);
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
      const cache = loadCacheDeadlines(route, profile, stored.value, live.value);
      const background = new Set();
      const visible = new Set(stored.value?.filter(visibleSession).map(s => s.id));
      const candidates = (live.value || []).filter(s => s.status === 'idle' && s.id && visible.has(s.session_key || s.id));
      // A turn can be idle while a detached shell process is still running.
      // Use the owning route and runtime ID, with a shared time budget per route.
      const until = Date.now() + 2500;
      for (let j = 0; j < candidates.length && Date.now() < until; j += 4) {
        await Promise.allSettled(candidates.slice(j, j + 4).map(async s => {
          const ms = Math.max(1, until - Date.now());
          const result = await deadline(Promise.resolve().then(() => host.requestProfile(route, 'process.list', { session_id: s.id }, ms)), ms);
          if (Array.isArray(result?.processes) && result.processes.some(p => p?.status === 'running')) background.add(s.session_key || s.id);
        }));
      }
      return { route, stored: stored.value ?? history.get(routeKey(route)), live: live.value, background, cacheDeadlines: await cache, stale: stored.status === 'rejected' };
    })));
  }
  return { sources, rows: timeline(sources), gatewayLabels: await labels };
}
const muted = { color: 'var(--ui-text-secondary)' };
const profileLabel = (route, labels) => `${route.profile} · ${gateway(route, labels)}`;
function ProfileIcon({ route, size, tooltip }) {
  const { AgentOrb, profileColor, profileColorSoft } = sdk;
  const color = profileColor?.(route.profile) || 'var(--ui-accent)';
  const icon = jsx('span', {
    'aria-hidden': true,
    className: 'rail-profile-icon',
    title: tooltip && !sdk.Tip ? tooltip : undefined,
    style: { display: 'inline-grid', placeItems: 'center', width: size, height: size, flex: 'none', borderRadius: '50%', color, background: AgentOrb ? undefined : profileColorSoft?.(color, 22) || 'var(--ui-stroke-secondary)', fontSize: size <= 18 ? 10 : 12, fontWeight: 700 },
    children: AgentOrb
      ? jsx(AgentOrb, { profile: route.profile, connectionId: route.connectionId, size })
      : Array.from(route.profile)[0]?.toUpperCase() || '?',
  });
  return tooltip && sdk.Tip ? jsx(sdk.Tip, { label: tooltip, children: icon }) : icon;
}
const STATUS_COLORS = {
  'Needs input': 'var(--portal-status-attention, var(--ui-status-warning))',
  'Working': 'var(--ui-accent)',
  'Unread': 'var(--ui-success, var(--ui-accent))',
  'Idle': 'var(--ui-text-quaternary)',
};
// Desktop exposes the live dot, but not Chats' spinner or its state atom.
// Match the native dot's rendered variants; if they change, the dot still works.
const workingMark = ':is([data-rail-working], [class~="bg-(--ui-accent)"][role="status"], [class~="border-(--ui-accent)"][role="status"]:not([class~="border-dashed"]))';
const jobMark = ':is([data-rail-background], [class~="border-(--ui-text-tertiary)"][role="status"])';
const subagentMark = '[class~="border-dashed"][class~="border-(--ui-accent)"][role="status"]';
const readMark = ':is([data-rail-read], [class~="size-1"][aria-hidden="true"])';
// Use the image from the running Desktop, including Vite's asset hash.
let cardTexture;
function chatsCardTexture() {
  if (cardTexture) return cardTexture;
  const find = rules => {
    for (const rule of rules) {
      if (rule.selectorText?.includes('agent-heading') && rule.selectorText.includes('::before')) {
        const image = rule.style?.background?.match(/url\(["']?([^"')]+)["']?\)/)?.[1];
        if (image) return image;
      }
      const nested = rule.cssRules && find(rule.cssRules);
      if (nested) return nested;
    }
  };
  for (const sheet of globalThis.document?.styleSheets || []) {
    try {
      const image = find(sheet.cssRules);
      if (image) return cardTexture = `url(${JSON.stringify(new URL(image, sheet.href || document.baseURI).href)})`;
    } catch { /* Desktop may include stylesheets that CSSOM cannot read. */ }
  }
}
const STATUS_MOTION_CSS = `
@keyframes rail-status-orbit { to { rotate: 1turn; } }
.rail-feed { font-family: var(--portal-font-body, inherit); }
.rail-feed button { font-family: inherit; }
.rail-session-title { font-size: var(--portal-type-ui-size, 0.875rem); transform: translateX(${TITLE_NUDGE}px); }
.rail-session-row, .rail-session-list { border-radius: calc(var(--portal-sidebar-row-radius, var(--portal-radius-control, 6px)) + 5px); }
.rail-session-row { isolation: isolate; }
.rail-session-row:focus-visible {
  --rail-card-tint: var(--portal-sidebar-row-selected, color-mix(in srgb, var(--ui-accent, currentColor) 22%, transparent));
  --rail-card-fill: var(--portal-sidebar-agent-fill-open, linear-gradient(var(--rail-card-tint), var(--rail-card-tint)));
  --rail-card-rule: color-mix(in srgb, var(--portal-sidebar-agent-rule-open, transparent), var(--ui-accent) 40%);
}
.rail-session-row[aria-current="true"]:not(:focus-visible) {
  --rail-card-tint: color-mix(in srgb, var(--ui-accent, currentColor) 10%, transparent);
  --rail-card-fill: var(--portal-sidebar-agent-fill, linear-gradient(var(--rail-card-tint), var(--rail-card-tint)));
  --rail-card-rule: var(--portal-sidebar-agent-rule, transparent);
}
.rail-session-row:is(:focus-visible, [aria-current="true"]) {
  /* Desktop's native card fills are already gradients. */
  --rail-card-ground: var(--rail-card-fill), var(--portal-sidebar-background, var(--ui-bg, Canvas));
  color: var(--portal-sidebar-row-selected-ink, inherit);
}
.rail-session-row:is(:focus-visible, [aria-current="true"])::before,
.rail-session-row:is(:focus-visible, [aria-current="true"])::after {
  content: ''; position: absolute; inset: 0; z-index: -1; border-radius: inherit; pointer-events: none;
}
.rail-session-row:is(:focus-visible, [aria-current="true"])::before {
  background: var(--rail-card-ground);
  box-shadow: var(--portal-sidebar-agent-shadow, none);
  outline: 1px solid var(--rail-card-rule);
  outline-offset: -1px;
}
.rail-session-row:is(:focus-visible, [aria-current="true"])::after {
  inset: 1px;
  background: var(--rail-card-texture, none) center / cover no-repeat, var(--rail-card-ground);
  background-blend-mode: color-dodge, normal, normal;
  opacity: var(--portal-sidebar-agent-texture-opacity, 0.05);
}
.rail-session-row:focus-visible { outline: 2px solid transparent; outline-offset: -2px; }
.rail-session-list:has(.rail-session-row:focus-visible) .rail-session-row[aria-current="true"]:not(:focus-visible)::before,
.rail-session-list:has(.rail-session-row:focus-visible) .rail-session-row[aria-current="true"]:not(:focus-visible)::after { visibility: hidden; }
.rail-session-list:focus-visible { outline: 1px solid var(--portal-focus-ring-color, var(--ui-accent)); outline-offset: -1px; }
@media (forced-colors: active) {
  .rail-session-row:focus-visible { outline-color: Highlight; }
}
.rail-run-spinner, .rail-run-orbit, .rail-run-label { display: none; }
.rail-run-spinner, .rail-run-orbit {
  position: absolute; inset: 0; margin: auto; width: 12px; height: 12px;
  color: var(--ui-accent); pointer-events: none; animation: rail-status-orbit 1s linear infinite;
}
.rail-run-orbit { animation-duration: 2s; }
.rail-run-label { color: var(--ui-accent); }
.rail-session-row:has(.rail-status-slot ${workingMark}) :is(.rail-run-spinner, .rail-run-working),
.rail-session-row:has(.rail-status-slot ${jobMark}) :is(.rail-run-orbit, .rail-run-job),
.rail-session-row:has(.rail-status-slot ${subagentMark}) :is(.rail-run-orbit, .rail-run-subagents) { display: inline-block; }
.rail-session-row:has(.rail-status-slot :is(${workingMark}, ${jobMark}, ${subagentMark})) .rail-row-age { display: none; }
.rail-status-slot:has(:is(${workingMark}, ${jobMark}, ${subagentMark})) > .rail-status-original { opacity: 0; }
.rail-session-row:where(:has(.rail-status-slot ${readMark})) :is(.rail-row-text, .rail-row-age) { opacity: 0.68; }
.rail-session-row:is(:focus-visible, [aria-current="true"]) .rail-row-text { opacity: 1; }
.rail-session-row[data-rail-cache-cold] .rail-profile-icon { filter: grayscale(1); }
@media (prefers-reduced-motion: reduce) {
  :is(.rail-run-spinner, .rail-run-orbit) { animation: none; }
}
[data-renderer-animations-paused] :is(.rail-run-spinner, .rail-run-orbit) { animation: none; }
`;
function RunningGlyphs() {
  return [
    jsxs('svg', { className: 'rail-run-spinner', viewBox: '0 0 10 10', 'aria-hidden': true, children: [
      jsx('circle', { cx: 5, cy: 5, r: 4, fill: 'none', stroke: 'currentColor', strokeOpacity: 0.25, strokeWidth: 1.6 }),
      jsx('path', { d: 'M5 1a4 4 0 0 1 4 4', fill: 'none', stroke: 'currentColor', strokeLinecap: 'round', strokeWidth: 1.6 }),
    ] }, 'spinner'),
    jsx('svg', { className: 'rail-run-orbit', viewBox: '0 0 10 10', 'aria-hidden': true, children:
      jsx('circle', { cx: 5, cy: 5, r: 3.8, fill: 'none', stroke: 'currentColor', strokeDasharray: '1.6 2.4', strokeLinecap: 'round', strokeWidth: 1.6 }),
    }, 'orbit'),
  ];
}
function StateBadge({ status, unread }) {
  // Like Chats, live activity takes precedence over unread. Keep unavailable
  // data visibly distinct from an idle session.
  const label = status || (unread ? 'Unread' : 'Idle');
  const color = STATUS_COLORS[label];
  const size = label === 'Idle' ? 4 : 6;
  const dot = jsx('span', {
    role: 'img', 'aria-label': label, title: sdk.Tip ? undefined : label,
    'data-rail-working': label === 'Working' ? '' : undefined,
    'data-rail-background': label === BACKGROUND ? '' : undefined,
    'data-rail-read': label === 'Idle' ? '' : undefined,
    style: { display: 'inline-block', flex: 'none', boxSizing: 'border-box', width: size, height: size, marginInline: (10 - size) / 2, borderRadius: '50%', backgroundColor: color || 'transparent', border: color ? undefined : '1px solid var(--ui-text-secondary)' },
  });
  return sdk.Tip ? jsx(sdk.Tip, { label, children: dot }) : dot;
}
const rowStyle = { display: 'grid', position: 'relative', width: '100%', gridTemplateColumns: 'minmax(0, 1fr) auto', gap: '3px 8px', textAlign: 'left', padding: '12px 14px 12px 10px', borderBottom: '1px solid color-mix(in srgb, var(--ui-stroke-secondary) 45%, transparent)', cursor: 'pointer' };
const time = ms => new Date(ms).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', second: '2-digit' });
function open(row, afterOpen) {
  Promise.resolve().then(() => host.openSession(row.id, { profile: row.route.targetProfile || row.route.profile, route: row.route }))
    .then(afterOpen)
    .catch(error => host.notify({ kind: 'error', message: `Rail: ${error.message || error}` }));
}
function moveRailFocus(direction, count = 1) {
  const focused = document.activeElement;
  const list = focused?.closest('.rail-session-list');
  if (!list) return;
  const rows = Array.from(list.querySelectorAll('.rail-session-row'));
  const current = rows.indexOf(focused);
  const start = current < 0 ? (direction > 0 ? -1 : rows.length) : current;
  const next = direction === 0 ? 0 : Math.max(0, Math.min(rows.length - 1, start + direction * count));
  rows[next]?.focus();
}
const vimPrefixes = new WeakMap();
const archiving = new Set();
let lastArchived;
let restoring = false;
async function setArchived(row, archived) {
  const result = await host.requestProfile(row.route, 'session.archive', {
    session_id: row.id, profile: row.route.targetProfile || row.route.profile, archived,
  }, 10000, { spawnPriority: 'foreground' });
  const confirmed = result?.archived === archived ||
    (result?.archived === undefined && result?.ok === true && result.session_id === row.id);
  if (!confirmed) throw Error(`Gateway did not confirm the ${archived ? 'archive' : 'restore'}`);
}
async function archiveRow(row, button, list) {
  if (document.activeElement !== button || archiving.has(row.key)) return;
  archiving.add(row.key);
  try {
    await setArchived(row, true);
    lastArchived = { row };
    await queryClient.cancelQueries({ queryKey: KEY });
    if (document.activeElement === button) {
      const visible = Array.from(list.querySelectorAll('.rail-session-row'));
      const index = visible.indexOf(button);
      (visible[index + 1] || visible[index - 1] || list).focus();
    }
    queryClient.setQueryData(KEY, previous => previous && {
      ...previous,
      rows: previous.rows.filter(item => item.key !== row.key),
      sources: previous.sources.map(source => routeKey(source.route) === routeKey(row.route)
        ? { ...source, stored: source.stored?.filter(session => session.id !== row.id) }
        : source),
    });
    void queryClient.invalidateQueries({ queryKey: KEY });
    host.notify({ kind: 'success', message: 'Rail: Session archived. Press u in Rail to undo.' });
  } catch (error) {
    host.notify({ kind: 'error', message: `Rail: Could not archive session: ${error.message || error}` });
  } finally {
    archiving.delete(row.key);
  }
}
async function undoArchive() {
  const entry = lastArchived;
  if (!entry || restoring || archiving.has(entry.row.key)) return;
  restoring = true;
  archiving.add(entry.row.key);
  try {
    await setArchived(entry.row, false);
    if (lastArchived === entry) lastArchived = undefined;
    await queryClient.invalidateQueries({ queryKey: KEY });
    host.notify({ kind: 'success', message: 'Rail: Session restored' });
  } catch (error) {
    host.notify({ kind: 'error', message: `Rail: Could not restore session: ${error.message || error}` });
  } finally {
    archiving.delete(entry.row.key);
    restoring = false;
  }
}
function onRailKeyDown(event) {
  const { currentTarget: list, key } = event;
  const prefix = vimPrefixes.get(list);
  vimPrefixes.delete(list);
  if (event.defaultPrevented || event.nativeEvent?.isComposing || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
  const digit = /^[0-9]$/.test(key) && (key !== '0' || prefix?.count);
  if (!digit && !['g', 'j', 'k', 'u', 'ArrowUp', 'ArrowDown'].includes(key)) return;
  event.preventDefault();
  event.stopPropagation();
  if (key === 'u') return event.repeat ? undefined : undoArchive();
  if (digit) {
    vimPrefixes.set(list, { count: Math.min(Number.MAX_SAFE_INTEGER, (prefix?.count || 0) * 10 + Number(key)) });
  } else if (key === 'g') {
    if (event.repeat || !prefix?.g) vimPrefixes.set(list, { g: true });
    else moveRailFocus(0);
  } else {
    const count = key === 'j' || key === 'k' ? prefix?.count : undefined;
    moveRailFocus(key === 'k' || key === 'ArrowUp' ? -1 : 1, count);
  }
}
function Rail({ excluded, saveExcluded, focus, focusComposer }) {
  const q = useQuery({ queryKey: KEY, queryFn: () => {
    const previous = queryClient.getQueryData(KEY);
    return load(previous?.sources, previous?.gatewayLabels);
  }, refetchInterval: 15000, retry: false });
  const gatewayLabels = q.data?.gatewayLabels;
  const focusedId = useValue(focus.id);
  const focusedOwner = useValue(focus.owner);
  const hidden = useValue(excluded);
  const profiles = q.data?.sources || [];
  const included = ({ route }) => !hidden.includes(routeKey(route));
  const selected = profiles.filter(included);
  const allRows = q.data?.rows || [];
  const rows = allRows.filter(included);
  // The SDK dot is keyed only by stored ID, not by gateway or profile.
  // Known ID collisions must use the routed status. Otherwise allow Chats'
  // live unread marker on settled rows even when the gateway has not saved it.
  const ids = new Set();
  const ambiguousIds = new Set();
  for (const { id } of allRows) {
    if (ids.has(id)) ambiguousIds.add(id);
    ids.add(id);
  }
  const down = selected.filter(s => s.stale).map(s => profileLabel(s.route, gatewayLabels));
  return jsx('div', { style: { height: '100%', overflowY: 'auto' }, children: jsxs('section', { className: 'rail-feed', style: { '--rail-card-texture': chatsCardTexture(), width: '100%', maxWidth: '960px', marginInline: 'auto', boxSizing: 'border-box', padding: '8px 12px' }, children: [
    jsx('style', { children: STATUS_MOTION_CSS }),

    profiles.length > 0 && jsx('div', { role: 'group', 'aria-label': 'Filter by profile', style: { display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 6, marginBottom: 12 }, children: profiles.map(source => {
        const { route } = source;
        const key = routeKey(route);
        const pressed = included(source);
        const label = profileLabel(route, gatewayLabels);
        const button = jsxs('button', {
          type: 'button', title: sdk.Tip ? undefined : label, 'aria-label': label, 'aria-pressed': pressed,
          style: { display: 'inline-grid', placeItems: 'center', position: 'relative', width: 34, height: 34, borderRadius: 8, border: '1px solid transparent', cursor: 'pointer' },
          onClick: () => {
            const current = excluded.get();
            saveExcluded(current.includes(key) ? current.filter(id => id !== key) : [...current, key]);
          },
          children: [
            jsx('span', { style: { display: 'inline-flex', opacity: pressed ? 1 : 0.45, filter: pressed ? undefined : 'grayscale(1)' }, children: jsx(ProfileIcon, { route, size: PROFILE_ICON_SIZE }) }),
            pressed && jsx('span', { 'aria-hidden': true, style: { position: 'absolute', right: -2, bottom: -2, borderRadius: '50%', width: 13, height: 13, fontSize: 9, lineHeight: '13px', textAlign: 'center', background: 'var(--ui-bg, Canvas)', color: 'var(--ui-accent)', boxShadow: '0 0 0 1px var(--ui-accent)' }, children: '✓' }),
          ],
        }, key);
        return sdk.Tip ? jsx(sdk.Tip, { label, children: button }, key) : button;
    }) }),
    q.isError && jsx('p', { role: 'status', style: muted, children: q.data ? 'Refresh failed; showing the previous snapshot.' : 'Could not load gateway connections.' }),
    down.length > 0 && jsx('p', { role: 'status', style: muted, children: `Unavailable: ${down.join(', ')}` }),
    !rows.length && !q.isPending && !q.isError && jsx('p', { style: muted, children: profiles.length && !selected.length ? 'Select a profile to see its sessions.' : 'No recent sessions available.' }),
    // Like Desktop's remote screen, claim bare keys before type-to-focus and
    // opt out of terminal close routing. This applies only while Rail has focus.
    jsx('ul', { className: 'rail-session-list', 'aria-label': 'Recent sessions', 'data-terminal': '', 'data-remote-screen': '', tabIndex: rows.length ? 0 : -1, style: { listStyle: 'none', padding: 0, margin: 0 }, onKeyDown: onRailKeyDown, onBlur: event => {
      if (!event.currentTarget.contains(event.relatedTarget)) vimPrefixes.delete(event.currentTarget);
    }, children: rows.map(row => {
      const current = row.id === focusedId && focusedOwner?.connectionId === (row.route.connectionId || 'local') && focusedOwner.profile === row.route.profile;
      const cacheCold = Number.isFinite(row.cacheWarmUntil) && row.cacheWarmUntil * 1000 <= Date.now();
      return jsx('li', { children: jsxs('button', { type: 'button', className: 'rail-session-row', 'aria-keyshortcuts': 'E', 'data-rail-cache-cold': cacheCold ? '' : undefined, 'aria-current': current ? 'true' : undefined, style: rowStyle, onClick: () => open(row), onKeyDown: event => {
        if ((event.key !== 'Enter' && event.key !== 'e') || event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || event.nativeEvent?.isComposing) return;
        event.preventDefault();
        event.stopPropagation();
        const list = event.currentTarget?.closest('.rail-session-list');
        if (list) vimPrefixes.delete(list);
        if (event.repeat) return;
        if (event.key === 'Enter') open(row, focusComposer);
        else if (list) return archiveRow(row, event.currentTarget, list);
      }, children: [
      jsxs('span', { style: { gridColumn: '1 / -1', display: 'flex', alignItems: 'center', gap: TITLE_GAP, paddingRight: 22, minWidth: 0, overflowWrap: 'anywhere' }, children: [
        jsx(ProfileIcon, { route: row.route, size: PROFILE_ICON_SIZE, tooltip: profileLabel(row.route, gatewayLabels) }),
        jsx('strong', { className: 'rail-row-text rail-session-title', children: row.title }),
      ] }),
      jsx('span', { className: 'rail-row-text', style: { ...muted, gridRow: 2, gridColumn: 1, alignSelf: 'baseline', paddingInlineStart: PROFILE_ICON_SIZE + TITLE_GAP + TITLE_NUDGE, minWidth: 0, overflowWrap: 'anywhere' }, title: row.folder, children: `${gateway(row.route, gatewayLabels)} · ${row.route.profile} · ${row.project}` }),

      jsxs('span', { style: { ...muted, gridRow: 2, gridColumn: 2, alignSelf: 'baseline', fontSize: 12, textAlign: 'right' }, children: [
        jsx('span', { className: 'rail-row-age', children: row.activity ? jsx('time', { dateTime: new Date(row.activity).toISOString(), children: time(row.activity) }) : 'Time unknown' }),
        jsx('span', { className: 'rail-run-label rail-run-working', children: 'Working' }),
        jsx('span', { className: 'rail-run-label rail-run-job', children: 'Background job' }),
        jsx('span', { className: 'rail-run-label rail-run-subagents', children: 'Subagents working' }),
      ] }),
      jsxs('span', { className: 'rail-status-slot', style: { position: 'absolute', right: STATUS_INSET, top: 12, width: 10, height: 18, display: 'grid', placeItems: 'center', transform: 'scale(1.5)' }, children: [
        jsx('span', { className: 'rail-status-original', style: { display: 'inline-flex' }, children:
          sdk.SessionStatusDot && !ambiguousIds.has(row.id) && (row.route.primary === true ? row.status !== 'Stale' : !row.status)
            ? jsx(sdk.SessionStatusDot, { storedSessionId: row.id })
            : jsx(StateBadge, { status: row.status, unread: row.unread }),
        }),
        jsx(RunningGlyphs, {}),
      ] }),
      ] }) }, row.key);
    }) }),
  ] }) });
}
export default {
  id: 'rail', name: NAME, description: 'A flat, live timeline of sessions across profiles and gateways.',
  register(ctx) {
    const run = () => {
      if (typeof host.revealPane !== 'function') {
        host.notify?.({ kind: 'error', message: `Open ${NAME} from its dock tab on this version of Desktop.` });
        return false;
      }
      host.undismissPane?.(DOCK_ID);
      host.revealPane(DOCK_ID);
      return true;
    };
    // Sidebar contributions can only navigate to a route. Keep /rail as an
    // entry point, but mount no feed there: return to Chats and reveal the dock.
    const openFromSidebar = node => {
      if (!node) return;
      ctx.setTimeout(() => {
        if (!node.isConnected) return;
        host.navigate('/');
        run();
      }, 0);
    };
    const filterKey = 'excludedProfiles';
    const saved = ctx.storage.get(filterKey, []);
    const excluded = atom(Array.isArray(saved) ? saved : []);
    const saveExcluded = next => {
      ctx.storage.set(filterKey, next);
      excluded.set(next);
    };
    const focus = {
      id: host.state?.focusedStoredSessionId ?? atom(null),
      owner: host.state?.focusedSessionOwner ?? atom(null),
    };
    const focusComposer = () => ctx.runAction?.('composer.focus');
    ctx.register({ id: 'dock', area: 'panes', title: NAME, data: { placement: 'right', width: '320px', dock: { pane: 'workspace', pos: 'right' } }, render: () => jsx(Rail, { excluded, saveExcluded, focus, focusComposer }) });
    const focusSession = list => (list.querySelector('.rail-session-row[aria-current="true"]') || list.querySelector('.rail-session-row') || list).focus();

    const visibleList = () => Array.from(document.querySelectorAll('.rail-session-list'))
      .find(node => node.getClientRects().length && !node.closest('[inert]'));
    const claimRailFocus = () => {
      const list = visibleList();
      if (list) return focusSession(list);
      if (run()) {
        let checks = 40;
        const afterReveal = () => {
          const dock = visibleList();
          if (dock) focusSession(dock);
          else if (--checks > 0) ctx.setTimeout(afterReveal, 25);
          else host.notify({ kind: 'error', message: `Could not focus the ${NAME} dock tab.` });
        };
        ctx.setTimeout(afterReveal, 0);
      }
    };
    const focusRail = () => {
      const palette = document.querySelector?.('[role="dialog"]:has([cmdk-root])') ?? document.activeElement?.closest('[role="dialog"]');
      let checks = 40;
      const afterClose = () => {
        if (palette?.isConnected) {
          if (--checks > 0) ctx.setTimeout(afterClose, 25);
          return;
        }
        // Palette close restores composer focus on a frame, and Radix can
        // restore the trigger after unmount. Claim focus after both handoffs.
        ctx.setTimeout(claimRailFocus, 32);
      };
      ctx.setTimeout(afterClose, 0);
    };
    const toggleRailFocus = () => {
      const list = document.activeElement?.closest('.rail-session-list');
      if (!list) return focusRail();
      vimPrefixes.delete(list);
      focusComposer();
    };
    ctx.register({ id: 'page', area: ROUTES_AREA, data: { path: PATH }, render: () => jsx('span', { hidden: true, ref: openFromSidebar }) });
    ctx.register({ id: 'nav', area: SIDEBAR_NAV_AREA, data: { path: PATH, label: NAME, codicon: 'history' } });
    ctx.register({ id: 'open', area: PALETTE_AREA, data: { id: 'rail.open', label: `Open ${NAME}`, keywords: ['activity', 'timeline', 'sessions'], run } });
    ctx.register({ id: 'focus', area: PALETTE_AREA, data: { id: 'rail.focus', label: FOCUS_LABEL, keywords: ['activity', 'timeline', 'keyboard'], run: focusRail } });
    ctx.register({ id: 'focus-keybind', area: KEYBINDS_AREA, data: { id: 'rail.focus', label: FOCUS_LABEL, category: 'view', defaults: ['mod+;'], run: toggleRailFocus } });
    for (const [id, label, direction] of [['previous', 'Move Up', -1], ['next', 'Move Down', 1]]) {
      ctx.register({ id, area: KEYBINDS_AREA, data: { id: `rail.${id}`, label: `${NAME}: ${label}`, category: 'view', defaults: [], run: () => moveRailFocus(direction) } });
    }
    let pending = false;
    for (const type of ['message.start', 'message.complete', 'session.started', 'session.updated', 'session.closed', 'session.deleted', 'approval.request', 'approval.settled', 'clarify.request', 'gateway.ready']) {
      ctx.onEvent(type, () => {
        if (pending) return;
        pending = true;
        ctx.setTimeout(() => { pending = false; void queryClient.invalidateQueries({ queryKey: KEY }); }, 3000);
      });
    }
  },
};
