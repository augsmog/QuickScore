// Production-candidate paper-card journey. The browser uses the real text intake and
// review screens. Optical recognition and the physical camera are separate device checks.
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { chromium } from 'playwright';
import { containOffline } from './journeys/offline-containment.mjs';

assert.equal(process.env.RELEASE_ROUND_SIM, '1', 'Run via the production round release suite');
const base = process.env.BASE_URL;
const out = process.env.OUT_DIR;
assert.ok(base && out, 'Set BASE_URL and OUT_DIR for the release suite');
await mkdir(out, { recursive: true });
const cases = [];
const pass = id => { cases.push({ id, status: 'pass' }); console.log('PASS', id); };
const id = 'release-paper-round';
const account = { id: 'anon-paper-host', name: 'Sam', provider: 'anonymous' };
const initial = [
  ['sam-a', 'Sam', 4], ['sam-b', 'Sam', 0], ['pat', 'Pat', 5],
].map(([id, name, first]) => ({ id, name, handicap: 0, scores: [first, ...Array(17).fill(0)] }));
initial[0].scores[9] = 6; // A value on another hole must survive every review unchanged.
const round = {
  id, name: 'Saturday paper card', creatorId: account.id, localCreator: true, eventKind: 'ordinary',
  status: 'active', createdAt: '2026-08-08T12:00:00Z', games: ['stroke_play'], betUnit: 2, hasTeams: false,
  course: { name: 'South course', holes: Array.from({ length: 18 }, (_, i) => ({ num: i+1, par: 4, hcp: i+1, yards: 370 })) },
  groups: [{ id: 'g', name: 'Saturday group', players: initial }],
};
const expected = structuredClone(initial);
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined });
try {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
  await containOffline(context, base);
  await context.addInitScript(({ account, round }) => {
    if (localStorage.getItem('snapscore-contests')) return;
    const seed = (key, state) => localStorage.setItem(key, JSON.stringify({ version: 0, state }));
    seed('snapscore-auth', { session: { user: account }, user: account, isAnonymous: true });
    seed('snapscore-onboarding', { hasCompletedOnboarding: true, hasSeenDemo: true });
    seed('snapscore-contests', { contests: [round], activeContestId: round.id });
  }, { account, round });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const cardURL = base + '/contest/' + id;
  const button = key => page.getByTestId(key);
  const read = () => page.evaluate(id => JSON.parse(localStorage.getItem('snapscore-contests')).state.contests.find(c => c.id === id), id);
  const ledger = async () => (await read()).groups[0].players;
  const submit = button('partial-confirm');
  const rows = values => ['Sam', 'Sam', 'Pat'].map((name, i) =>
    [name, ...values[i], ...Array(18 - values[i].length).fill('')].join(',')).join('\n');
  const firstScan = rows([[5, 4], [6, 3], [5, 'S']]);

  async function scan(data, mode = 'partial') {
    await page.goto(cardURL);
    await button('round-scan-' + mode).click();
    await button('scorecard-text-input').fill(data);
    await button('parse-scorecard-button').click();
    await page.waitForURL(url => url.pathname === '/scan/' + (mode === 'partial' ? 'partial-review' : 'review'));
    await (mode === 'partial' ? submit : button('scan-commit')).waitFor();
    return page.url();
  }
  async function mapPlayers() {
    await button('partial-map-0-sam-a').click();
    await button('partial-map-1-sam-b').click();
  }

  await scan(firstScan);
  assert.equal(await submit.isDisabled(), true, 'same-name players require explicit matches');
  assert.deepEqual(await ledger(), expected);
  pass('paper-scan-entry');

  await mapPlayers();
  const pat = button('partial-cell-input-2:2');
  assert.equal(await pat.inputValue(), '', 'unreadable paper cell stays blank');
  const sam = button('partial-cell-input-0:1');
  await sam.fill('4'); // Isolate each kind of invalid input from the existing-score conflict.
  await pat.fill('4');
  assert.ok(await submit.isEnabled());
  for (const input of ['0', '2.5', 'S']) {
    await pat.fill(input);
    assert.ok(await submit.isDisabled());
    assert.deepEqual(await ledger(), expected);
  }
  await pat.fill('4');
  assert.ok(await submit.isEnabled());
  pass('paper-review-blocks-invalid');

  await sam.fill('5');

  await page.getByText('A saved score differs from this card. Resolve the difference before saving.').waitFor();
  assert.equal(await submit.isDisabled(), true);
  await button('partial-cell-input-0:1').fill('4'); // Keep the previously accepted 4.
  assert.equal(await submit.isEnabled(), true);
  await button('partial-cancel').click();
  assert.deepEqual(await ledger(), expected, 'cancel before confirming must not apply a single cell');
  await button('parse-scorecard-button').click();
  await submit.waitFor();
  assert.equal(await pat.inputValue(), '4', 'returning to the review keeps the corrections');
  assert.equal(await submit.isEnabled(), true);
  pass('paper-score-conflict');

  await submit.evaluate(el => { el.click(); el.click(); });
  await page.waitForFunction(id => JSON.parse(localStorage.getItem('snapscore-contests')).state.contests
    .find(c => c.id === id).groups[0].players[2].scores[1] === 4, id);
  expected[0].scores[1] = 4;
  expected[1].scores.splice(0, 2, 6, 3);
  expected[2].scores[1] = 4;
  await page.reload();
  assert.deepEqual(await ledger(), expected, 'only reviewed cells changed, including after a cold reload');
  assert.equal((await read()).status, 'active');
  pass('paper-confirm-and-retry');

  const thirdHole = rows([['', '', 3], ['', '', 5], ['', '', 6]]);
  const oldPartial = await scan(thirdHole);
  await mapPlayers();
  assert.equal(await submit.isEnabled(), true);
  const oldFull = await scan(rows([Array(18).fill(4), Array(18).fill(5), Array(18).fill(6)]), 'full');
  await page.goto(cardURL);
  await button('end-round').click();
  await button('end-round-confirm').click();
  await button('resume-round').click();
  await button('end-round').waitFor();
  await page.goto(oldPartial);
  await page.getByText('The account, round, or group changed. Return to the active round and review again.').waitFor();
  assert.equal(await submit.count(), 0);
  await page.goto(oldFull);
  await page.getByText('This round changed. Open a new scorecard review from the active round.').waitFor();
  assert.ok(await button('scan-commit').isDisabled());
  assert.deepEqual(await ledger(), expected, 'receipts from the previous scoring session cannot change the card');
  await scan(thirdHole);
  await mapPlayers();
  assert.equal(await submit.isEnabled(), true, 'a fresh review is available after resuming');
  assert.deepEqual(errors, []);
  pass('paper-stale-review');
} finally {
  await browser.close();
  await writeFile(path.join(out, 'cases.json'), JSON.stringify({ cases }, null, 2) + '\n');
}
