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
const areas = { ROUTES_AREA: Symbol('routes'), SIDEBAR_NAV_AREA: Symbol('sidebar'), PALETTE_AREA: Symbol('palette'), KEYBINDS_AREA: Symbol('keybinds') };
const loadPlugin = (host = {}, globals = {}) => runInNewContext(
  `${source}\n;({ timeline, load, plugin, StateBadge, chatsCardTexture, STATUS_MOTION_CSS });`,
  { host, setTimeout, clearTimeout, ...areas, ...globals }, { filename },
);
const route = (connectionId, profile = 'default') => ({ mode: 'remote', connectionId, profile });
const session = (id, activity) => ({ id, last_active: activity });

test('Rail resolves the Chats card texture relative to its owning stylesheet', () => {
  const { chatsCardTexture } = loadPlugin({}, { URL, document: { styleSheets: [
    { get cssRules() { throw Error('Stylesheet is not readable'); } },
    { href: 'https://desktop.example/assets/app.css', cssRules: [{ cssRules: [{
      selectorText: '.portal-sidebar [data-slot="agent-heading"]::before',
      style: { background: 'url("./sidebar-agent-crt-abc.avif") center / cover no-repeat, var(--portal-agent-card-ground)' },
    }] }] },
  ] } });
  assert.equal(chatsCardTexture(), 'url("https://desktop.example/assets/sidebar-agent-crt-abc.avif")');
});

test('Rail layers the native card gradient directly beneath the texture', () => {
  const { STATUS_MOTION_CSS } = loadPlugin();
  assert.match(STATUS_MOTION_CSS, /--rail-card-ground:\s*var\(--rail-card-fill\),/);
  assert.match(STATUS_MOTION_CSS, /background: var\(--rail-card-texture, none\) center \/ cover no-repeat, var\(--rail-card-ground\)/);
});

test('renders one Chats-style status dot with accessible text', () => {
  const element = (type, props) => ({ type, props });
  const { StateBadge } = loadPlugin({}, { jsx: element, jsxs: element, sdk: {} });
  for (const [status, unread, label, color] of [
    ['Needs input', true, 'Needs input', 'var(--portal-status-attention, var(--ui-status-warning))'],
    ['Working', true, 'Working', 'var(--ui-accent)'],
    ['Background task running', true, 'Background task running', 'transparent'],
    ['', true, 'Unread', 'var(--ui-success, var(--ui-accent))'],
    ['Stale', false, 'Stale', 'transparent'],
    ['Live status unavailable', true, 'Live status unavailable', 'transparent'],
    ['', false, 'Idle', 'var(--ui-text-quaternary)'],
  ]) {
    const dot = StateBadge({ status, unread });
    assert.equal(dot.props['aria-label'], label);
    assert.equal(dot.props.style.backgroundColor, color);
    assert.equal(dot.props['data-rail-working'], label === 'Working' ? '' : undefined);
    assert.equal(dot.props['data-rail-background'], label === 'Background task running' ? '' : undefined);
    assert.equal(dot.props['data-rail-read'], label === 'Idle' ? '' : undefined);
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

test('checks background work by runtime ID and keeps completed processes from looking active', async () => {
  const r = route('talaria', 'julio');
  const runtimeIds = [];
  const { load } = loadPlugin({
    profileRoutes: async () => [r],
    listPersistedSessions: async () => ({ sessions: [{ id: 'first', unread: true }, { id: 'second' }, { id: 'third' }] }),
    connections: async () => [{ id: 'talaria', label: 'Talaria' }],
    requestProfile: async (owner, method, params) => {
      assert.equal(owner, r);
      if (method === 'session.active_list') return { sessions: [
        { id: 'runtime-a', session_key: 'first', status: 'idle' },
        { id: 'runtime-b', session_key: 'second', status: 'idle' },
        { id: 'runtime-c', session_key: 'third', status: 'waiting' },
      ] };
      assert.equal(method, 'process.list');
      runtimeIds.push(params.session_id);
      return { processes: [{ status: params.session_id === 'runtime-a' ? 'running' : 'exited' }] };
    },
  });
  const { rows, gatewayLabels } = await load();
  assert.equal(gatewayLabels.get('talaria'), 'Talaria');
  assert.deepEqual(runtimeIds, ['runtime-a', 'runtime-b']);
  assert.deepEqual(Array.from(rows, row => row.status), ['Background task running', '', 'Needs input']);
});

test('omits suppressed cron runs without hiding completed cron responses', () => {
  const { timeline } = loadPlugin();
  const rows = timeline([{ route: route('talaria', 'julio'), stored: [
    { id: 'suppressed', source: 'cron', end_reason: 'cron_suppressed', message_count: 0 },
    { id: 'response', source: 'cron', message_count: 2 },
  ] }]);
  assert.deepEqual(Array.from(rows, row => row.id), ['response']);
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

test('reads prompt cache deadlines from the owning gateway without treating missing data as cold', async () => {
  const r = route('talaria', 'julio');
  const { load } = loadPlugin({
    profileRoutes: async () => [r],
    listPersistedSessions: async () => ({ sessions: [{ id: 'cold' }, { id: 'warm' }, { id: 'unknown' }] }),
    requestProfile: async (owner, method, params) => {
      assert.equal(owner, r);
      if (method === 'session.active_list') return { sessions: [{ id: 'runtime-warm', session_key: 'warm', status: 'working' }] };
      assert.equal(method, 'session.stats');
      assert.equal(params.profile, 'julio');
      return { prompt_cache_warm_until: { cold: 0, 'runtime-warm': 2000000000 }[params.session_id] };
    },
  });
  const { rows } = await load();
  assert.deepEqual(Array.from(rows, row => [row.id, row.cacheWarmUntil]), [['cold', 0], ['unknown', undefined], ['warm', 2000000000]]);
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
  const revealed = [];
  const { plugin } = loadPlugin({ navigate: path => navigations.push(path), revealPane: id => revealed.push(id) }, {
    atom: value => ({ get: () => value }), jsx: (type, props) => ({ type, props }),
  });
  plugin.register({ register: entry => registrations.push(entry), onEvent() {}, storage: new Map(), setTimeout: fn => fn() });
  assert.equal(plugin.id, 'rail');
  assert.equal(plugin.name, 'Speed Rail');
  const byArea = new Map(registrations.filter(entry => entry.id !== 'focus').map(entry => [entry.area, entry]));
  assert.equal(registrations.length, 8);
  const dock = byArea.get('panes');
  assert.equal(dock.title, 'Speed Rail');
  assert.equal(dock.data.placement, 'right');
  assert.equal(dock.data.dock.pane, 'workspace');
  assert.equal(dock.data.dock.pos, 'right');
  assert.equal(byArea.get(areas.ROUTES_AREA).data.path, '/rail');
  assert.equal(typeof byArea.get(areas.ROUTES_AREA).render, 'function');
  assert.equal(byArea.get(areas.SIDEBAR_NAV_AREA).data.path, '/rail');
  assert.equal(byArea.get(areas.SIDEBAR_NAV_AREA).data.label, 'Speed Rail');
  assert.equal(byArea.get(areas.SIDEBAR_NAV_AREA).data.codicon, 'history');
  const action = byArea.get(areas.PALETTE_AREA).data;
  assert.equal(action.id, 'rail.open');
  assert.equal(action.label, 'Open Speed Rail');
  action.run();
  assert.deepEqual(navigations, []);
  assert.deepEqual(revealed, ['rail:dock']);
  const redirect = byArea.get(areas.ROUTES_AREA).render();
  assert.equal(redirect.props.hidden, true);
  redirect.props.ref({ isConnected: true });
  assert.deepEqual(navigations, ['/']);
  assert.deepEqual(revealed, ['rail:dock', 'rail:dock']);
});

test('Focus Rail prefers the selected session and falls back to the first row', () => {
  const entries = [];
  const navigations = [];
  const doc = { querySelectorAll: () => [list] };

  let focused;
  const first = { focus: () => { focused = 'first'; } };
  let selected = { focus: () => { focused = 'selected'; } };
  const list = { getClientRects: () => [{}], closest: () => null, querySelector: selector => selector.includes('aria-current') ? selected : first, focus: () => { focused = 'list'; } };
  const { plugin } = loadPlugin({ navigate: path => navigations.push(path) }, { jsx: (type, props) => ({ type, props }), atom: value => ({ get: () => value }), document: doc });
  plugin.register({ register: entry => entries.push(entry), onEvent() {}, storage: new Map(), setTimeout: fn => fn() });
  const command = entries.find(entry => entry.area === areas.PALETTE_AREA && entry.data.id === 'rail.focus');
  assert.equal(command.data.label, 'Focus Speed Rail');
  const keybind = entries.find(entry => entry.area === areas.KEYBINDS_AREA && entry.data.id === 'rail.focus');
  assert.deepEqual(Array.from(keybind.data.defaults), ['mod+;']);
  keybind.data.run();
  assert.equal(focused, 'selected');
  selected = null;
  keybind.data.run();
  assert.equal(focused, 'first');
  assert.deepEqual(navigations, []);

});

test('Focus Rail shortcut toggles between the chosen row and the composer', () => {
  const entries = [], actions = [], navigations = [];
  const composer = { closest: () => null };
  const doc = { activeElement: composer, querySelectorAll: () => [list] };
  const list = { getClientRects: () => [{}], closest: () => null, querySelector: () => row };
  const row = { closest: selector => selector === '.rail-session-list' ? list : null, focus: () => { doc.activeElement = row; } };
  const { plugin } = loadPlugin({ navigate: path => navigations.push(path) }, { atom: value => ({ get: () => value }), document: doc });
  plugin.register({ register: entry => entries.push(entry), onEvent() {}, storage: new Map(), setTimeout: fn => fn(),
    runAction: id => { actions.push(id); doc.activeElement = composer; } });
  const shortcut = entries.find(entry => entry.id === 'focus-keybind').data.run;
  shortcut();
  assert.equal(doc.activeElement, row);
  shortcut();
  assert.equal(doc.activeElement, composer);
  assert.deepEqual(actions, ['composer.focus']);
  assert.deepEqual(navigations, []);

});

test('Focus Rail reveals the docked tab without navigating', () => {
  const entries = [];
  const timers = [];
  const revealed = [];
  const navigations = [];
  let mounted = false;
  let focused = false;
  const list = { getClientRects: () => [{}], closest: () => null, querySelector: () => null, focus: () => { focused = true; } };
  const { plugin } = loadPlugin({ revealPane: id => revealed.push(id), navigate: path => navigations.push(path) }, {
    atom: value => ({ get: () => value }), document: { querySelectorAll: () => mounted ? [list] : [] },
  });
  plugin.register({ register: entry => entries.push(entry), onEvent() {}, storage: new Map(), setTimeout: fn => timers.push(fn) });
  entries.find(entry => entry.id === 'focus').data.run();
  timers.shift()();
  timers.shift()();
  assert.deepEqual(revealed, ['rail:dock']);
  assert.deepEqual(navigations, []);
  mounted = true;
  while (timers.length) timers.shift()();
  assert.equal(focused, true);
  assert.deepEqual(navigations, []);
});

test('Focus Rail waits until the closing palette restores composer focus', () => {
  const entries = [];
  const timers = [];
  const palette = { isConnected: true };
  const composer = {};
  const doc = { activeElement: { closest: () => palette }, querySelectorAll: () => [list] };
  const list = { getClientRects: () => [{}], closest: () => null, querySelector: () => null, focus: () => { doc.activeElement = list; } };
  const { plugin } = loadPlugin({}, { atom: value => ({ get: () => value }), document: doc });
  plugin.register({ register: entry => entries.push(entry), onEvent() {}, storage: new Map(), setTimeout: fn => timers.push(fn) });
  entries.find(entry => entry.id === 'focus').data.run();
  timers.shift()();
  assert.notEqual(doc.activeElement, list);
  palette.isConnected = false;
  doc.activeElement = composer;
  while (timers.length) timers.shift()();
  assert.equal(doc.activeElement, list);
});

test('Rail keyboard actions move focus without opening sessions or leaving the feed', () => {
  const entries = [];
  const doc = { activeElement: null };
  const list = { querySelectorAll: () => rows, closest: () => list };
  const rows = [0, 1, 2].map(i => ({
    closest: () => list,
    focus: () => { doc.activeElement = rows[i]; },
  }));
  const { plugin } = loadPlugin({}, { atom: value => ({ get: () => value }), document: doc });
  plugin.register({ register: entry => entries.push(entry), onEvent() {}, storage: new Map() });
  const actions = new Map(entries.filter(e => e.area === areas.KEYBINDS_AREA).map(e => [e.data.id, e.data.run]));
  const up = actions.get('rail.previous');
  const down = actions.get('rail.next');
  down();
  assert.equal(doc.activeElement, null);
  doc.activeElement = list;
  down();
  assert.equal(doc.activeElement, rows[0]);
  down();
  assert.equal(doc.activeElement, rows[1]);
  up();
  up();
  assert.equal(doc.activeElement, rows[0]);
});

test('focused Rail list supports Vim motions without leaking prefixes across blur', () => {
  const entries = [];
  const doc = { activeElement: null };
  const list = { querySelectorAll: () => rows, closest: () => list, contains: node => node === list || rows.includes(node) };
  const rows = Array.from({ length: 5 }, () => ({ closest: () => list, focus() { doc.activeElement = this; } }));
  const element = (type, props) => ({ type, props });
  const { plugin } = loadPlugin({}, {
    document: doc, jsx: element, jsxs: element,
    atom: value => ({ get: () => value }), useValue: atom => atom.get(), useQuery: () => ({}),
  });
  plugin.register({ register: entry => entries.push(entry), onEvent() {}, storage: new Map() });
  {
    const view = entries.find(entry => entry.id === 'dock').render();
    const feed = view.type(view.props).props.children;
    const handlers = feed.props.children.find(node => node?.type === 'ul').props;
    const press = (key, expected, modifiers = {}, handled = true) => {
      let prevented = false;
      let stopped = false;
      // Desktop's window capture handler routes unbound printable keys to
      // the composer before the list's React handler can see them.
      if (key.length === 1 && !modifiers.ctrlKey && !('data-terminal' in handlers)) {
        doc.activeElement = null;
        assert.equal(doc.activeElement, expected, `${key}: Desktop routed focus to the composer`);
      }
      handlers.onKeyDown({ key, currentTarget: list, target: doc.activeElement,
        preventDefault: () => { prevented = true; }, stopPropagation: () => { stopped = true; }, ...modifiers });
      assert.equal(doc.activeElement, expected, key);
      assert.equal(prevented, handled, key);
      assert.equal(stopped, handled, key);
    };
    doc.activeElement = rows[0];
    press('j', rows[1]);
    press('k', rows[0]);
    press('3', rows[0]);
    press('j', rows[3]);
    press('g', rows[3]);
    press('g', rows[0]);
    press('9', rows[0]);
    press('j', rows[4]);
    press('2', rows[4]);
    press('k', rows[2]);
    press('j', rows[2], { ctrlKey: true }, false);
    press('3', rows[2]);
    handlers.onBlur({ currentTarget: list, relatedTarget: null });
    press('j', rows[3]);
    press('ArrowUp', rows[2]);
  }
});

test('e archives only the focused routed session and advances after confirmation', async () => {
  const entries = [], requests = [], notices = [];
  const east = { ...route('east'), targetProfile: 'backend' }, west = route('west');
  const sources = [{ route: east, stored: [session('same', 2)] }, { route: west, stored: [session('same', 1)] }];
  let finish, data, refreshed = false;
  const doc = {};
  const list = { querySelectorAll: () => buttons, focus: () => { doc.activeElement = list; } };
  const buttons = Array.from({ length: 2 }, () => ({ closest: () => list, focus() { doc.activeElement = this; } }));
  const element = (type, props) => ({ type, props });
  const { plugin, timeline } = loadPlugin({
    requestProfile: (...args) => { requests.push(args); return new Promise(resolve => { finish = resolve; }); },
    notify: notice => notices.push(notice),
  }, {
    document: doc, jsx: element, jsxs: element, sdk: {},
    atom: value => ({ get: () => value }), useValue: atom => atom.get(), useQuery: () => ({ data }),
    queryClient: { cancelQueries: async () => {}, setQueryData: (_, update) => { data = update(data); }, invalidateQueries: () => { refreshed = true; } },
  });
  data = { sources, rows: timeline(sources) };
  plugin.register({ register: entry => entries.push(entry), onEvent() {}, storage: new Map() });
  const view = entries.find(entry => entry.id === 'dock').render();
  const ul = view.type(view.props).props.children.props.children.find(node => node?.type === 'ul');
  const keydown = ul.props.children[0].props.children.props.onKeyDown;
  const press = options => keydown({ key: 'e', currentTarget: buttons[0], preventDefault() {}, stopPropagation() {}, ...options });
  buttons[0].focus();
  press({ repeat: true });
  assert.equal(requests.length, 0);
  const failed = press();
  assert.equal(requests.length, 1);
  finish({ archived: false });
  await failed;
  assert.equal(doc.activeElement, buttons[0]);
  assert.equal(data.rows.length, 2);
  assert.equal(notices[0].kind, 'error');
  const archived = press();
  press();
  assert.equal(requests.length, 2);
  assert.equal(requests[1][0], east);
  assert.equal(requests[1][1], 'session.archive');
  assert.deepEqual({ ...requests[1][2] }, { session_id: 'same', profile: 'backend', archived: true });
  assert.equal(doc.activeElement, buttons[0]);
  finish({ archived: true, session_key: 'same' });
  await archived;
  assert.equal(doc.activeElement, buttons[1]);
  assert.equal(data.rows.length, 1);
  assert.equal(data.rows[0].route, west);
  assert.equal(refreshed, true);
  // Undo still works when focus is on the list itself rather than a row.
  list.focus();
  const undo = options => ul.props.onKeyDown({ key: 'u', currentTarget: list, preventDefault() {}, stopPropagation() {}, ...options });
  undo({ repeat: true });
  assert.equal(requests.length, 2);
  const failedUndo = undo();
  assert.equal(requests.length, 3);
  assert.equal(requests[2][0], east);
  assert.equal(requests[2][1], 'session.archive');
  assert.deepEqual({ ...requests[2][2] }, { session_id: 'same', profile: 'backend', archived: false });
  finish({ archived: true });
  await failedUndo;
  assert.equal(notices.at(-1).kind, 'error');
  refreshed = false;
  const restored = undo();
  undo();
  assert.equal(requests.length, 4);
  finish({ archived: false, session_key: 'same' });
  await restored;
  assert.equal(refreshed, true);
  undo();
  assert.equal(requests.length, 4);
});

test('profile icon buttons filter Rail and preserve the selection on reload', async () => {
  const sources = ['east', 'west'].map(id => ({ route: { ...route(id), primary: id === 'east' }, stored: [{ ...session(id, 1), last_activity_description: id === 'east' ? 'Starting new turn' : 'Checking release notes' }], stale: id === 'west' }));
  const element = (type, props) => ({ type, props });
  const storage = new Map();
  const AgentOrb = Symbol('AgentOrb');
  const Tip = Symbol('Tip');
  const SessionStatusDot = Symbol('SessionStatusDot');
  const actions = [];
  const opened = [];
  let finishOpen;
  const focus = { id: 'east', owner: { connectionId: 'east', profile: 'default' } };
  const mount = () => {
    const registrations = [];
    const { plugin, timeline } = loadPlugin({ openSession: (id, options) => {
      opened.push([id, options.route.connectionId]);
      return new Promise(resolve => { finishOpen = resolve; });
    }, state: {
      focusedStoredSessionId: { get: () => focus.id }, focusedSessionOwner: { get: () => focus.owner },
    } }, {
      jsx: element, jsxs: element,
      sdk: { AgentOrb, Tip, SessionStatusDot },
      atom: value => ({ get: () => value, set: next => { value = next; } }),
      useValue: atom => atom.get(),
      useQuery: () => ({ data: { sources, rows: timeline(sources), gatewayLabels: new Map([['west', 'Talaria']]) } }),
    });
    plugin.register({ register: entry => registrations.push(entry), onEvent() {}, storage, runAction: id => actions.push(id) });
    return id => {
      const view = registrations.find(entry => entry.id === id).render();
      return view.type(view.props);
    };
  };
  const find = (node, match) => Array.isArray(node) ? node.flatMap(child => find(child, match))
    : node?.props ? [...(match(node) ? [node] : []), ...find(node.props.children, match)] : [];
  const toggles = view => find(view, node => node.type === 'button' && 'aria-pressed' in node.props);
  const rows = view => find(view, node => node.type === 'li').length;
  const render = mount();
  assert.equal(rows(render('dock')), 2);
  assert.equal(find(render('dock'), node => node.props.children === 'Starting new turn').length, 0);
  assert.equal(find(render('dock'), node => node.props.children === 'Checking release notes').length, 0);
  const coldRows = view => find(render(view), node => node.props['data-rail-cache-cold'] === '').length;
  assert.equal(coldRows('dock'), 0);
  sources[0].cacheDeadlines = new Map([['east', 0]]);
  assert.equal(coldRows('dock'), 1);

  delete sources[0].cacheDeadlines;
  const current = view => find(render(view), node => node.props['aria-current'] === 'true');
  assert.equal(current('dock').length, 1);
  focus.owner = { connectionId: 'west', profile: 'default' };
  assert.equal(current('dock').length, 0);
  focus.id = 'west';
  assert.equal(current('dock').length, 1);
  assert.equal(find(render('dock'), node => node.type === 'button' && /^(Refresh|Refreshing…)$/.test(node.props.children)).length, 0);
  assert.equal(find(render('dock'), node => typeof node.props.children === 'string' && /newest first/i.test(node.props.children)).length, 0);
  assert.equal(find(render('dock'), node => node.props.children === 'Profiles 2/2').length, 0);
  const options = toggles(render('dock'));
  assert.equal(options.length, 2);
  assert.equal(options[0].props.style.border, '1px solid transparent');
  assert.equal(find(options[0], node => node.props.children === '✓').length, 1);
  assert.equal(options[1].props['aria-label'], 'default · Talaria');
  assert.equal(find(render('dock'), node => node.props.children === 'Talaria · default · No project').length, 1);
  assert.equal(find(render('dock'), node => node.props.children === 'Unavailable: default · Talaria').length, 1);
  const expand = node => Array.isArray(node) ? node.map(expand) : typeof node?.type === 'function'
    ? expand(node.type(node.props)) : node?.props ? { ...node, props: { ...node.props, children: expand(node.props.children) } } : node;
  const orbs = find(expand(render('dock')), node => node.type === AgentOrb);
  assert.deepEqual(orbs.map(({ props }) => [props.connectionId, props.profile, props.size]), [
    ['east', 'default', 24], ['west', 'default', 24], ['east', 'default', 24], ['west', 'default', 24],
  ]);
  const tips = find(expand(render('dock')), node => node.type === Tip && node.props.label.startsWith('default · '));
  assert.deepEqual(tips.map(tip => [tip.props.label, tip.props.children.type]), [
    ['default · east', 'button'], ['default · Talaria', 'button'], ['default · east', 'span'], ['default · Talaria', 'span'],
  ]);
  const nativeDots = view => find(expand(view), node => node.type === SessionStatusDot);
  assert.deepEqual(nativeDots(render('dock')).map(dot => dot.props.storedSessionId), ['east']);
  sources[1].stale = false;
  sources[1].live = [{ id: 'runtime-west', session_key: 'west', status: 'idle' }];
  assert.deepEqual(nativeDots(render('dock')).map(dot => dot.props.storedSessionId), ['east', 'west']);
  sources[1].stale = true;
  delete sources[1].live;
  const spinnerCss = find(render('dock'), node => node.type === 'style').map(node => node.props.children).join('\n');
  assert.match(spinnerCss, /\.rail-feed[^}]*font-family: var\(--portal-font-body/);
  assert.match(spinnerCss, /\.rail-session-title[^}]*font-size: var\(--portal-type-ui-size, 0\.875rem\)/);
  assert.match(spinnerCss, /\.rail-session-title[^}]*transform: translateX\(1px\)/);
  assert.match(spinnerCss, /\.rail-session-row[^}]*border-radius: calc\(var\(--portal-sidebar-row-radius[^;]* \+ 5px\)/);
  assert.match(spinnerCss, /\.rail-session-row:focus-visible[^}]*--portal-sidebar-agent-fill-open/);
  assert.match(spinnerCss, /\.rail-session-row\[aria-current="true"\]:not\(:focus-visible\)[^}]*--portal-sidebar-agent-fill,/);
  assert.match(spinnerCss, /background-blend-mode: color-dodge, normal, normal/);
  assert.match(spinnerCss, /\.rail-session-list:has\(\.rail-session-row:focus-visible\) \.rail-session-row\[aria-current="true"\]:not\(:focus-visible\)[^}]*visibility: hidden;/);
  for (const marker of ['data-rail-working', 'data-rail-background', 'border-dashed', '.rail-run-orbit', 'prefers-reduced-motion', 'data-rail-read', 'grayscale(1)', '[class~="size-1"]']) {
    assert.ok(spinnerCss.includes(marker), marker);
  }
  {
    const rowButtons = find(expand(render('dock')), node => node.type === 'li').map(row => row.props.children);
    assert.equal(rowButtons.length, 2);
    for (const button of rowButtons) {
      const statusText = button.props.children.at(-2);
      assert.equal(button.props.children[0].props.style.alignItems, 'center');
      assert.equal(statusText.props.style.textAlign, 'right');
      assert.equal(statusText.props.style.gridRow, 2);
      assert.equal(statusText.props.style.gridColumn, 2);
      assert.equal(button.props.children[1].props.style.gridRow, 2);
      assert.equal(find(button, node => node.type === AgentOrb)[0].props.size, 24);
      assert.equal(button.props.children[0].props.style.gap, 9);
      assert.equal(button.props.children[1].props.style.paddingInlineStart, 34);

      const glyphs = find(button, node => node.type === 'svg').map(node => node.props.className);
      assert.deepEqual(glyphs, ['rail-run-spinner', 'rail-run-orbit']);
      for (const label of ['Working', 'Background job', 'Subagents working']) {
        assert.equal(find(button, node => node.props.children === label).length, 1);
      }
      assert.equal(button.props.children.at(-1).props.style.position, 'absolute');
      assert.equal(button.props.style.padding, '12px 14px 12px 10px');
      assert.equal(button.props.style.borderBottom, '1px solid color-mix(in srgb, var(--ui-stroke-secondary) 45%, transparent)');
      assert.equal(button.props.children.at(-1).props.style.right, 18);
      assert.equal(button.props.children.at(-1).props.style.top, 12);
      assert.equal(button.props.children.at(-1).props.style.transform, 'scale(1.5)');
    }
  }
  sources[1].stored.push(session('east', 1));
  assert.equal(nativeDots(render('dock')).length, 0);
  sources[1].stored.pop();
  options[1].props.onClick();
  assert.equal(current('dock').length, 0);
  assert.equal(toggles(render('dock'))[1].props['aria-pressed'], false);
  assert.equal(toggles(render('dock'))[1].props.style.border, '1px solid transparent');
  assert.equal(rows(render('dock')), 1);
  assert.equal(find(render('dock'), node => node.props.children === 'Unavailable: default · Talaria').length, 0);
  assert.equal(rows(mount()('dock')), 1);
  toggles(render('dock'))[0].props.onClick();
  assert.equal(rows(render('dock')), 0);
  assert.equal(find(render('dock'), node => node.props.children === 'Include all').length, 0);
  for (const toggle of toggles(render('dock'))) toggle.props.onClick();
  assert.equal(rows(render('dock')), 2);
  const selected = current('dock')[0];
  const event = { key: 'Enter', preventDefault() { this.prevented = true; }, stopPropagation() {} };
  selected.props.onKeyDown(event);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(event.prevented, true);
  assert.deepEqual(opened, [['west', 'west']]);
  assert.deepEqual(actions, []);
  finishOpen();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(actions, ['composer.focus']);
});
