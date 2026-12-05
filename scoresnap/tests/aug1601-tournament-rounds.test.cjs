// AUG-1601 (lead decision, PR #365): tournament-rounds never mutates a contest while rendering. A scored
// ordinary contest shows a plain "can't add rounds" screen; an unscored one converts only on a button
// press. These tests use the REAL contest store (no mocked mutations), so the store's own validators run.
const fs = require('fs'), path = require('path'), ts = require('typescript');
const root = path.resolve(__dirname, '..');
const abs = (p) => path.join(root, p);
function loader(overrides) {
  const cache = new Map();
  function load(file, deps = {}) {
    const key = path.relative(root, file).replace(/\.(tsx?|cjs|js)$/, '');
    if (cache.has(key)) return cache.get(key);
    const m = { exports: {} };
    cache.set(key, m.exports);
    const out = ts.transpileModule(fs.readFileSync(file, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, esModuleInterop: true, jsx: ts.JsxEmit.ReactJSX } }).outputText;
    const dir = path.dirname(file);
    const req = (id) => {
      if (id === '@/services/platform-alert') return { showAlert: () => {} };
      if (id.startsWith('.')) {
        const target = path.relative(root, path.resolve(dir, id));
        if (target in overrides) return overrides[target];
        for (const ext of ['.ts', '.tsx']) if (fs.existsSync(abs(target + ext))) return load(abs(target + ext));
        throw new Error(`cannot resolve ${id} from ${key}`);
      }
      if (id in overrides) return overrides[id];
      throw new Error(`unmocked ${id} from ${key}`);
    };
    new Function('require', 'module', 'exports', out)(req, m, m.exports);
    cache.set(key, m.exports);
    return m.exports;
  }
  return load;
}
const jsx = (type, props) => ({ type, props });
const nodes = (n) => (!n || typeof n !== 'object' ? [] : Array.isArray(n) ? n.flatMap(nodes) : [n, ...nodes(n.props?.children)]);
const textOf = (n) => (n == null ? '' : typeof n !== 'object' ? String(n) : Array.isArray(n) ? n.map(textOf).join('') : textOf(n.props?.children));
const holes = Array.from({ length: 18 }, (_, i) => ({ num: i + 1, par: 4, hcp: i + 1 }));
const ordinary = (scored) => ({
  id: 'c', name: 'Saturday', status: 'active', joinCode: 'ABC234', course: { name: 'Course', holes }, games: ['stroke_play'],
  groups: [{ id: 'g0', name: 'Group 1', players: [{ id: 'p0', name: 'Ann', handicap: 0, scores: Array(18).fill(0).map((_, i) => (scored && i === 0 ? 4 : 0)) }] }],
});
const multiGroup = () => { const c = ordinary(false); c.groups.push({ id: 'g1', name: 'Group 2', players: [{ id: 'p1', name: 'Bo', handicap: 0, scores: Array(18).fill(0) }] }); return c; };

function setup(tier, contest, { td = false } = {}) {
  const overrides = {};
  const load = loader(overrides);
  const ent = load(abs('src/services/entitlements.ts'));
  ent.setProEnabled(false); ent.setTdEnabled(td);
  const scan = { useScanStore: Object.assign((f) => f({ tier }), { getState: () => ({ tier }) }) };
  Object.assign(overrides, {
    'src/stores/scan-store': scan, 'src/stores/online-store': { useOnlineStore: { getState: () => ({ events: {} }) } },
    'src/config/auth': { REAL_AUTH_CONFIGURED: false }, 'src/stores/auth-store': { useAuthStore: { getState: () => ({}) } },
    'src/services/guest-join': { generateJoinCode: () => 'ABC234' }, 'src/services/tournament-sync': { syncScore: async () => {} },
    'src/ui/AnimatedPressable': { AnimatedPressable: 'Pressable' }, 'src/ui/SafeScreen': { SafeScreen: 'SafeAreaView' },
    zustand: require('zustand'), 'zustand/middleware': { persist: (f) => f, createJSONStorage: () => ({}) }, '@react-native-async-storage/async-storage': {},
    'expo-crypto': { randomUUID: () => '00000000-0000-4000-8000-000000000001' },
  });
  const { useContestStore } = load(abs('src/stores/contest-store.ts'));
  useContestStore.setState({ contests: [contest] });
  const hook = Object.assign((f) => f(useContestStore.getState()), useContestStore);
  const replace = [];
  const states = []; let cursor = 0;
  Object.assign(overrides, {
    'src/stores/contest-store': { ...load(abs('src/stores/contest-store.ts')), useContestStore: hook },
    react: { useState: (init) => { const i = cursor++; if (!(i in states)) states[i] = init; return [states[i], (v) => { states[i] = v; }]; } },
    'react/jsx-runtime': { jsx, jsxs: jsx },
    'react-native': new Proxy({ Platform: { OS: 'ios' } }, { get: (o, k) => o[k] || k }),
    'expo-router': { Redirect: 'Redirect', useRouter: () => ({ push: () => {}, back: () => {}, replace: (h) => replace.push(h) }), useLocalSearchParams: () => ({ id: 'c' }) },
    'lucide-react-native': new Proxy({}, { get: (o, k) => k }), 'expo-haptics': { impactAsync: () => {}, notificationAsync: () => {}, ImpactFeedbackStyle: { Light: 1 }, NotificationFeedbackType: { Success: 1 } },
    'react-native-safe-area-context': { SafeAreaView: 'SafeAreaView' },
  });
  const Screen = load(abs('app/contest/[id]/tournament-rounds.tsx')).default;
  return { store: useContestStore, replace, render: () => { cursor = 0; return Screen(); } };
}
const find = (tree, id) => nodes(tree).find((n) => n.props?.testID === id);

test('(a) TD subscriber, scored ordinary contest: no throw, the message shows, the contest is untouched', () => {
  const s = setup('td', ordinary(true));
  const before = JSON.stringify(s.store.getState().contests);
  let tree; expect(() => { tree = s.render(); }).not.toThrow();
  expect(textOf(tree)).toContain("Rounds can't be added after scoring has started");
  expect(find(tree, 'convert-to-tournament')).toBeUndefined();
  expect(JSON.stringify(s.store.getState().contests)).toBe(before);
  find(tree, 'rounds-locked-back').props.onPress();
  expect(s.replace).toHaveLength(1);
});

test('(b) TD subscriber, unscored ordinary contest: render changes nothing; the button press converts and it persists', () => {
  const s = setup('td', ordinary(false));
  const before = JSON.stringify(s.store.getState().contests);
  const tree = s.render();
  expect(JSON.stringify(s.store.getState().contests)).toBe(before);
  expect(s.store.getState().contests[0].isTournament).toBeFalsy();
  find(tree, 'convert-to-tournament').props.onPress();
  const after = s.store.getState().contests[0];
  expect(after.isTournament).toBe(true);
  expect(after.rounds).toHaveLength(1);
  expect(after.rounds[0].groups[0].players[0].scores).toEqual(Array(18).fill(0));
  expect(textOf(s.render())).not.toContain('Convert to tournament');
});

test('a free or Pro account is redirected away and nothing changes, scored or not (TD off)', () => {
  for (const tier of ['free', 'pro']) for (const scored of [true, false]) {
    const s = setup(tier, ordinary(scored)); const before = JSON.stringify(s.store.getState().contests);
    expect(s.render().type).toBe('Redirect');
    expect(JSON.stringify(s.store.getState().contests)).toBe(before);
  }
});

test('(c) a free account holding an existing multi-group contest: what the real store does today', () => {
  const s = setup('free', multiGroup());
  const id = 'c';
  // Non-structural edits are allowed.
  expect(() => s.store.getState().updateContest(id, { name: 'Renamed' })).not.toThrow();
  expect(s.store.getState().contests[0].name).toBe('Renamed');
  // A structural/rules edit re-validates the hosting shape for the account's tier.
  let outcome = 'saved';
  try { s.store.getState().updateContest(id, { games: ['stroke_play', 'skins'] }); } catch (e) { outcome = e.message; }
  // Real behaviour (follow-up, not a 1.0.1 blocker): a lapsed TD account cannot save a games, rules, group or
  // round edit on a multi-group contest it still holds. Renames and scoring are unaffected.
  expect(outcome).toBe('Your plan does not include this hosting configuration');
  expect(s.store.getState().contests[0].games).toEqual(['stroke_play']);
});
