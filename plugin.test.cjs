const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { test } = require('node:test');
const { runInNewContext } = require('node:vm');

const filename = join(__dirname, 'plugin.js');
// Evaluate the actual plugin with the host-provided imports replaced by test stubs.
const source = readFileSync(filename, 'utf8')
  .replace(/^import .*;$/gm, '')
  .replace(/^export (?=(?:async )?function )/gm, '')
  .replace(/^export default /m, 'const plugin = ');
const areas = { ROUTES_AREA: Symbol('routes'), SIDEBAR_NAV_AREA: Symbol('sidebar'), PALETTE_AREA: Symbol('palette') };
const loadPlugin = (host = {}, globals = {}) => runInNewContext(
  `${source}\n;({ timeline, load, plugin, StateBadge });`,
  { host, setTimeout, clearTimeout, ...areas, ...globals }, { filename },
);
const route = (connectionId, profile = 'default') => ({ mode: 'remote', connectionId, profile });
const session = (id, activity) => ({ id, last_active: activity });

test('renders distinct state icons with readable labels', () => {
  const element = (type, props) => ({ type, props });
  const { StateBadge } = loadPlugin({}, { jsx: element, jsxs: element });
  for (const [status, icon] of [['Working', '▶'], ['Needs input', '!'], ['Stale', '↻'], ['Live status unavailable', '?'], ['', '·']]) {
    const badge = StateBadge({ status });
    assert.equal(badge.props.children[0].props.children, icon);
    assert.equal(badge.props.children[0].props['aria-hidden'], true);
    assert.equal(badge.props.children[1], status || 'No live activity');
  }
});

test('unread and needs input can coexist without guessing unread status', () => {
  const { timeline } = loadPlugin();
  const rows = timeline([
    { route: route('east'), stored: [{ id: 'both', unread: true }, { id: 'unknown' }], live: [{ session_key: 'both', status: 'waiting' }] },
    { route: route('west'), stored: [{ id: 'old', unread: true }], stale: true },
  ]);
  const byId = Object.fromEntries(rows.map(row => [row.id, row]));
  assert.equal(byId.both.status, 'Needs input');
  assert.equal(byId.both.unread, true);
  assert.equal(byId.unknown.unread, false);
  assert.equal(byId.old.unread, false);
});

test('merges gateway histories into one newest-first timeline', () => {
  const { timeline } = loadPlugin();
  const rows = timeline([
    { route: route('east'), stored: [session('oldest', 1700000000), session('middle', 1700000020000)] },
    { route: route('west'), stored: [session('newest', '2023-11-14T22:13:50Z'), session('second', 1700000025)] },
  ]);
  assert.deepEqual(Array.from(rows, row => row.id), ['newest', 'second', 'middle', 'oldest']);
});

test('retains last-known rows as stale after a deadline and filters hidden/internal sessions', async () => {
  const r = route('east');
  const { load } = loadPlugin({
    profileRoutes: async () => [r],
    listPersistedSessions: () => new Promise(() => {}),
    requestProfile: async () => ({ sessions: [] }),
  }, { setTimeout: fn => setTimeout(fn, 5) });
  const stored = [session('visible', 1700000000), { id: 'hidden', hidden: true }, { id: 'child', is_internal_child: true }];
  const result = await load([{ route: r, stored }]);
  assert.deepEqual(Array.from(result.rows, row => [row.id, row.status]), [['visible', 'Stale']]);
  assert.equal(result.sources[0].stale, true);
});

test('keeps the same session ID distinct across gateways', () => {
  const { timeline } = loadPlugin();
  const rows = timeline([
    { route: route('east'), stored: [session('shared', 1700000000)], live: [{ session_key: 'shared', status: 'waiting' }] },
    { route: route('west'), stored: [session('shared', 1700000001)], live: [{ session_key: 'shared', status: 'working' }] },
  ]);
  assert.deepEqual(Array.from(rows, row => [row.id, row.route.connectionId, row.status]), [
    ['shared', 'west', 'Working'], ['shared', 'east', 'Needs input'],
  ]);
  assert.notEqual(rows[0].key, rows[1].key);
});

test('keeps healthy history and persisted-only rows during a partial outage', async () => {
  const healthy = route('healthy');
  const offline = route('offline');
  const degraded = route('degraded');
  const { load } = loadPlugin({
    profileRoutes: async () => [offline, healthy, degraded],
    listPersistedSessions: async r => {
      if (r === offline) throw Error('history offline');
      return { sessions: [session(r.connectionId, 1700000000)] };
    },
    requestProfile: async r => {
      if (r !== healthy) throw Error('live offline');
      return { sessions: [{ session_key: 'healthy', status: 'working' }] };
    },
  });
  const { rows, sources } = await load();
  assert.deepEqual(Array.from(sources.filter(s => !s.stored), s => s.route.connectionId), ['offline']);
  const statuses = new Map(Array.from(rows, row => [row.id, row.status]));
  assert.deepEqual(statuses, new Map([['healthy', 'Working'], ['degraded', 'Live status unavailable']]));
});

test('registers the Rail route, sidebar link, and working palette action', () => {
  const registrations = [];
  const navigations = [];
  const { plugin } = loadPlugin({ navigate: path => navigations.push(path) });
  plugin.register({ register: entry => registrations.push(entry), onEvent() {} });
  assert.equal(plugin.id, 'rail');
  const byArea = new Map(registrations.map(entry => [entry.area, entry]));
  assert.equal(registrations.length, 4);
  const dock = byArea.get('panes');
  assert.equal(dock.title, 'Rail');
  assert.equal(dock.data.placement, 'right');
  assert.equal(dock.data.dock.pane, 'workspace');
  assert.equal(dock.data.dock.pos, 'right');
  assert.equal(byArea.get(areas.ROUTES_AREA).data.path, '/rail');
  assert.equal(typeof byArea.get(areas.ROUTES_AREA).render, 'function');
  assert.equal(byArea.get(areas.SIDEBAR_NAV_AREA).data.path, '/rail');
  assert.equal(byArea.get(areas.SIDEBAR_NAV_AREA).data.label, 'Rail');
  const action = byArea.get(areas.PALETTE_AREA).data;
  assert.equal(action.id, 'rail.open');
  action.run();
  assert.deepEqual(navigations, ['/rail']);
});
