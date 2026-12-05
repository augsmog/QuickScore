// Run against a local Expo web export with the production feature flags.
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { containOffline } from './journeys/offline-containment.mjs';

const base = process.env.BASE_URL || 'http://127.0.0.1:8089';
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined });
const context = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
const errors = [];
const page = await context.newPage();
const complete = {
  id: 'clubhouse-complete', name: 'Sunday singles', course: {
    name: 'North Course', holes: Array.from({ length: 18 }, (_, i) => ({ num: i + 1, par: 4, hcp: i + 1, yards: 340 })),
  },
  status: 'completed', betUnit: 2, hasTeams: false, games: ['stroke_play'], createdAt: '2026-12-05T14:00:00Z',
  groups: [{ id: 'g1', name: 'Group 1', players: [
    { id: 'p1', name: 'Tina', scores: Array(18).fill(4), handicap: 0 },
    { id: 'p2', name: 'Jake', scores: Array(18).fill(5), handicap: 0 },
  ] }],
};
const shortened = structuredClone(complete);
shortened.id = 'clubhouse-short';
shortened.name = 'Saturday singles';
shortened.course.name = 'South Course';
shortened.completionReason = 'ended_early';
for (const player of shortened.groups[0].players) player.scores.fill(0, 10);
try {
  await containOffline(context, base);
  await context.addInitScript(contests => {
    const user = { id: 'anon-persona', name: 'Tina', provider: 'anonymous' };
    localStorage.setItem('snapscore-auth', JSON.stringify({ version: 0, state: { session: { user }, user, isAnonymous: true } }));
    localStorage.setItem('snapscore-onboarding', JSON.stringify({ version: 0, state: { hasCompletedOnboarding: true, hasSeenDemo: true } }));
    if (localStorage.getItem('snapscore-contests')) return;
    localStorage.setItem('snapscore-contests', JSON.stringify({ state: { contests, activeContestId: null }, version: 0 }));
  }, [complete, shortened]);
  page.setDefaultTimeout(8000);
  page.on('console', message => { if (message.type() === 'error' && message.text().includes('Error:')) console.error(message.text()); });
  page.on('pageerror', err => errors.push(err.message));
  await page.goto(base);
  await page.getByTestId('home-new-contest').waitFor();
  await page.getByRole('tab', { name: 'Profile' }).click();
  await page.getByText('Scoring average', { exact: true }).waitFor();
  await page.getByText('72.0', { exact: true }).waitFor();
  console.log('Tina: full 18 counts toward the scoring average; a second, shortened card with 10 holes does not.');
  await page.getByRole('tab', { name: 'Contests' }).click();
  await page.getByLabel('Open round, Saturday singles').click();
  await page.getByRole('tab', { name: 'Settlement' }).click();
  await page.getByTestId('settlement-ended-partial').waitFor();
  assert.equal(await page.getByRole('button', { name: /Share results/i }).count(), 0);
  console.log('Jake: Contests → ended round → Settlement explains the missing payout.');
  await page.getByRole('button', { name: 'Back', exact: true }).click();
  await page.getByLabel('Open round, Sunday singles').click();
  await page.getByRole('tab', { name: 'Settlement' }).click();
  await page.getByRole('button', { name: 'Share results', exact: true }).waitFor();
  console.log('Casey: Contests → complete round → Settlement exposes the share action.');
  await page.goto(base);
  await page.getByTestId('home-scan').click();
  await page.waitForURL(url => url.pathname === '/scan');
  // Inject the scan service response at its real handoff to Review. No camera or cloud OCR is exercised here.
  const row = { name: 'Oscar', scores: Array(18).fill(4), confidence: Array(18).fill(1), nameConfidence: 1 };
  row.scores[2] = 'S';
  await page.goto(base + '/scan/review?' + new URLSearchParams({ scanData: JSON.stringify([row]) }));
  const blank = page.getByLabel('Oscar, hole 3, blank, needs review', { exact: true });
  await blank.click();
  assert.equal(await page.getByRole('button', { name: 'Zero, unavailable' }).isDisabled(), true);
  await page.getByRole('button', { name: '5', exact: true }).click();
  await page.getByLabel('Oscar, hole 3, 5', { exact: true }).click();
  await page.getByRole('button', { name: 'Delete score, leave blank' }).click();
  await blank.waitFor();
  assert.equal(await page.getByTestId('scan-commit').isDisabled(), true);
  assert.deepEqual(errors, []);
  console.log('Oscar: an OCR letter opens as blank. A numeric correction is accepted and deleting it blocks confirmation.');
} catch (error) {
  console.error(page.url(), await page.locator('body').innerText(), errors);
  throw error;
} finally {
  await browser.close();
}
