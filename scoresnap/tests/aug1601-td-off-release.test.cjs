// AUG-1601 release decision, 5 Dec 2026: 1.0.1 ships free. Pro and Tournament Director are both
// off: no purchase service is started, no Tournament Director paywall route or row exists, and the
// store listing does not mention a paid plan. Written before the change; each test fails without it.
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
globalThis.__DEV__ = false;
const root = path.resolve(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');

test('both shipping profiles pin Pro and Tournament Director off, and the example env says so', () => {
  const eas = JSON.parse(read('eas.json'));
  for (const name of ['testflight', 'production']) {
    expect(eas.build[name].env.EXPO_PUBLIC_PRO_ENABLED).toBe('false');
    expect(eas.build[name].env.EXPO_PUBLIC_TD_ENABLED).toBe('false');
  }
  expect(read('.env.example')).toMatch(/^EXPO_PUBLIC_TD_ENABLED=false$/m);
});

test('the Tournament Director switch defaults off and nothing reads its env except its config module', () => {
  const ent = require('../src/services/entitlements.ts');
  expect(ent.tdEnabled()).toBe(false);
  expect(read('src/config/td-membership.ts')).toContain('process.env.EXPO_PUBLIC_TD_ENABLED ?? "false"');
  expect(read('app/_layout.tsx')).toContain('import "../src/config/td-membership";');
  expect(read('src/services/entitlements.ts')).not.toContain('process.env');
});

test('tournament hosting controls are offered only when TD is sold or the account already has it', () => {
  const ent = require('../src/services/entitlements.ts');
  ent.setTdEnabled(false);
  expect(['free', 'pro'].map((t) => ent.tournamentControlsEnabled(t))).toEqual([false, false]);
  expect(ent.tournamentControlsEnabled('td')).toBe(true);
  ent.setTdEnabled(true);
  expect(['free', 'pro', 'td'].map((t) => ent.tournamentControlsEnabled(t))).toEqual([true, true, true]);
  ent.setTdEnabled(false);
});

test('no screen routes to the TD paywall unless TD is sold', () => {
  for (const file of ['app/contest/new.tsx', 'app/contest/[id]/edit.tsx', 'app/contest/[id]/tournament-rounds.tsx']) {
    const lines = read(file).split('\n').filter((l) => l.includes('paywall?tier=td'));
    expect(lines.length).toBeGreaterThan(0);
    for (const l of lines) expect(l).toContain('tdEnabled()');
  }
  // Settings: the only TD route sits inside the tdEnabled() condition.
  const settings = read('app/settings.tsx');
  expect(settings).toMatch(/\{tdEnabled\(\) && tier !== "td" && \(\s*<AnimatedPressable[^>]*accessibilityLabel=\{C\.td\}/);
  // The add-group and add-round buttons on the edit and rounds screens are not rendered without TD.
  expect(read('app/contest/[id]/edit.tsx')).toMatch(/tournamentControlsEnabled\(tier\) && \(\s*<AnimatedPressable onPress=\{addGroup\}/);
  expect(read('app/contest/[id]/tournament-rounds.tsx')).toMatch(/tournamentControlsEnabled\(tier\) && \(\s*<AnimatedPressable\s+onPress=\{handleAddRound\}/);
});

describe('purchase service with Pro and Tournament Director both off', () => {
  const ent = require('../src/services/entitlements.ts');
  const sdk = {
    configure: jest.fn(),
    addCustomerInfoUpdateListener: jest.fn(),
    getCustomerInfo: jest.fn(async () => ({ entitlements: { active: {} } })),
    getOfferings: jest.fn(async () => ({ current: null })),
    logIn: jest.fn(async () => ({ customerInfo: { entitlements: { active: {} } } })),
  };
  function loadPurchases() {
    const module = { exports: {} };
    const out = ts.transpileModule(read('src/services/purchases.ts'), { compilerOptions: { module: ts.ModuleKind.CommonJS, esModuleInterop: true } }).outputText;
    const deps = {
      'react-native': { Platform: { OS: 'ios' }, NativeModules: { RNPurchases: {} } },
      '@react-native-async-storage/async-storage': { getItem: async () => null, setItem: async () => {} },
      '@sentry/react-native': { captureException: jest.fn() },
      'react-native-purchases': { __esModule: true, default: sdk, LOG_LEVEL: {}, PURCHASES_ERROR_CODE: {} },
      '../stores/scan-store': { useScanStore: { getState: () => ({ setTier: jest.fn() }) } },
      './entitlements': ent,
      '../stores/persisted-keys': { TD_CONVERSION_SEEN_KEY: 'k' },
      './posthog-log': { posthogAppLogger: { tournamentDirectorEntitlementStarted: jest.fn() } },
      './td-conversion': require('../src/services/td-conversion.ts'),
    };
    new Function('require', 'module', 'exports', out)((n) => { if (n in deps) return deps[n]; throw new Error(`Unexpected import ${n}`); }, module, module.exports);
    return module.exports;
  }
  beforeEach(() => { Object.values(sdk).forEach((f) => f.mockClear?.()); process.env.EXPO_PUBLIC_REVENUECAT_APPLE_KEY = 'rc-test-key'; ent.setProEnabled(false); ent.setTdEnabled(false); });
  afterAll(() => { delete process.env.EXPO_PUBLIC_REVENUECAT_APPLE_KEY; ent.setProEnabled(false); ent.setTdEnabled(false); });

  test('RevenueCat is never configured, no offerings are requested, nobody is logged in', async () => {
    const svc = loadPurchases();
    await svc.initPurchases('user-1');
    expect(sdk.configure).not.toHaveBeenCalled();
    expect(await svc.getOfferings()).toBeNull();
    expect(sdk.getOfferings).not.toHaveBeenCalled();
    expect(sdk.getCustomerInfo).not.toHaveBeenCalled();
    expect(sdk.logIn).not.toHaveBeenCalled();
  });
  test.each([['Pro', 'setProEnabled'], ['Tournament Director', 'setTdEnabled']])('it is configured again when %s is switched on', async (_n, setter) => {
    ent[setter](true);
    await loadPurchases().initPurchases();
    expect(sdk.configure).toHaveBeenCalledTimes(1);
  });
});
