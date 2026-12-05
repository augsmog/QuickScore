// Run against a local Expo web export. Optional SHEET_SCREENSHOT and
// SCORECARD_SCREENSHOT paths capture the unmodified 390px rendering.
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { completedRounds } from './journeys/acceptance-common.mjs';
import { containOffline } from './journeys/offline-containment.mjs';
import { getSafeAreaProfile } from './safe-area-profiles.mjs';

const base = process.env.BASE_URL || 'http://127.0.0.1:8159';
const noInsets = { top: 0, right: 0, bottom: 0, left: 0 };
const scenarios = [
  { viewport: { width: 320, height: 568 }, insets: noInsets },
  { viewport: { width: 390, height: 844 }, insets: { ...noInsets, top: 47, bottom: getSafeAreaProfile('iphone-15-pro').bottom } },
  { viewport: { width: 667, height: 375 }, insets: { top: 0, right: 47, bottom: 21, left: 47 }, largeText: true },
];
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined });
const round = completedRounds()[0];
Object.assign(round, {
  name: 'Saturday Round', status: 'active', eventKind: 'ordinary', localCreator: true, creatorId: 'anon-sheet-organizer',
});
round.groups[0].players.forEach(player => player.scores.fill(0, 3));

async function openScorecard(viewport, owner, insets = noInsets, card = round) {
  const context = await browser.newContext({ viewport, serviceWorkers: 'block' });
  await containOffline(context, base);
  await context.addInitScript(({ round, owner }) => {
    const key = 'snapscore-contests';
    if (!localStorage.getItem(key)) {
      const user = { id: owner ? round.creatorId : 'anon-other-golfer', name: 'Sam', provider: 'anonymous' };
      const seed = (key, state) => localStorage.setItem(key, JSON.stringify({ version: 0, state }));
      seed('snapscore-auth', { session: { user }, user, isAnonymous: true });
      seed('snapscore-onboarding', { hasCompletedOnboarding: true, hasSeenDemo: true });
      const otherCards = ['Friday', 'Thursday', 'Wednesday'].map(name => ({
        ...round, id: name, name, createdAt: '2026-11-01T12:00:00Z', status: 'completed', completionReason: undefined,
      }));
      seed(key, { contests: [...otherCards, round], activeContestId: round.id });
    }
    // Observe production AsyncStorage writes, including duplicate terminal saves.
    const setItem = Storage.prototype.setItem;
    window.endSheetSaves = 0;
    Storage.prototype.setItem = function (field, value) {
      if (field === key && JSON.parse(value).state.contests.some(c => c.id === round.id && c.completionReason === 'ended_early')) {
        window.endSheetSaves++;
      }
      return setItem.call(this, field, value);
    };
  }, { round: card, owner });
  const page = await context.newPage();
  // Set the browser's CSS env(safe-area-inset-*) values before either RN provider mounts.
  const cdp = await context.newCDPSession(page);
  await cdp.send('Emulation.setSafeAreaInsetsOverride', { insets });
  const errors = [];
  page.on('pageerror', err => errors.push(err.message));
  page.setDefaultTimeout(10000);
  await page.goto(base + '/contest/' + round.id);
  await page.getByTestId('round-status-chip').waitFor();
  await page.evaluate(() => document.fonts.ready);
  return { context, page, errors };
}

function savedRound(page) {
  return page.evaluate(id => JSON.parse(localStorage.getItem('snapscore-contests')).state.contests.find(c => c.id === id), round.id);
}

async function openSheet(page, opener) {
  await opener.click();
  const sheet = page.getByTestId('end-round-sheet');
  await sheet.waitFor();
  await page.evaluate(() => Promise.allSettled(document.getAnimations()
    .filter(a => a.effect?.getComputedTiming().endTime < Infinity).map(a => a.finished)));
  return sheet;
}

async function checkGeometry(page, sheet, largeText, expectedInsets) {
  if (largeText) {
    // Browser-only simulation of enlarged text. Preserve the real component,
    // controls and layout, and scale only rendered plain-text leaf elements.
    const count = await sheet.evaluate(root => {
      const labels = Array.from(root.querySelectorAll('*')).filter(el => el.childElementCount === 0 && el.textContent.trim());
      for (const el of labels) {
        const style = getComputedStyle(el);
        const font = parseFloat(style.fontSize);
        const line = parseFloat(style.lineHeight);
        el.style.fontSize = font * 1.6 + 'px';
        el.style.lineHeight = (Number.isFinite(line) ? line : font * 1.2) * 1.6 + 'px';
      }
      return labels.length;
    });
    assert.ok(count >= 3, 'large-text scenario styles title and controls');
  }
  const surface = await sheet.evaluate(el => {
    const r = el.getBoundingClientRect(), s = getComputedStyle(el);
    // Read the same hidden CSS measurement used by react-native-safe-area-context.
    const probe = Array.from(document.body.children).find(node =>
      node.style.position === 'fixed' && node.style.visibility === 'hidden' && node.style.transitionProperty === 'padding');
    if (!probe) throw Error('Safe-area provider measurement is missing');
    const css = getComputedStyle(probe);
    const insets = { top: parseFloat(css.paddingTop), right: parseFloat(css.paddingRight),
      bottom: parseFloat(css.paddingBottom), left: parseFloat(css.paddingLeft) };
    return { insets, left: r.left, right: r.right, bottom: r.bottom, top: r.top, width: innerWidth, height: innerHeight,
      corners: [s.borderTopLeftRadius, s.borderTopRightRadius, s.borderBottomLeftRadius, s.borderBottomRightRadius].map(parseFloat) };
  });
  const { left, right, top, bottom, width, height, corners, insets } = surface;
  assert.deepEqual(insets, expectedInsets, 'browser measured all requested safe-area edges');
  assert.deepEqual([left, right, bottom], [0, width, height], 'surface reaches both side edges and the viewport bottom');
  assert.ok(top >= 0 && top < bottom, 'surface stays within the viewport');
  assert.ok(corners[0] > 0 && corners[1] > 0 && corners[2] === 0 && corners[3] === 0, 'only the top corners are rounded');
  const bounds = [];
  let endButtonBottomGap;
  for (const name of ['cancel', 'confirm']) {
    const button = sheet.getByTestId('end-round-' + name);
    if (largeText) await button.scrollIntoViewIfNeeded();
    const target = await button.evaluate(el => {
      const r = el.getBoundingClientRect();
      const points = [[0.5,0.5],[0.1,0.1],[0.9,0.1],[0.1,0.9],[0.9,0.9]];
      const reachable = points.every(([x,y]) => el.contains(document.elementFromPoint(r.x + r.width*x, r.y + r.height*y)));
      return { left:r.left, right:r.right, top:r.top, bottom:r.bottom, width:r.width, height:r.height, reachable };
    });
    assert.ok(target.width >= 44 && target.height >= 44, name + ' meets 44px touch dimensions');
    assert.ok(target.left > left && target.right < right && target.top >= top && target.bottom <= bottom + 1, name + ' is inside the sheet');
    assert.ok(target.left >= insets.left && target.right <= width - insets.right, name + ' clears the side safe areas');
    if (name === 'confirm') {
      endButtonBottomGap = height - target.bottom;
      // Chromium can return fractional CSS pixels after scrolling enlarged text.
      assert.ok(Math.abs(endButtonBottomGap - (24 + insets.bottom)) < 0.5,
        'final button clears the viewport bottom by 24px plus the measured safe inset');
    }
    if (width <= 390) {
      assert.deepEqual([target.left - left, right - target.right], [20, 20], name + ' keeps compact horizontal padding inside the surface');
    }
    assert.ok(target.reachable, name + ' is visible and hit-testable at center and four insets');
    bounds.push([Math.round(target.width),Math.round(target.height)]);
  }
  console.log('PASS sheet geometry', { viewport: [width,height], largeText, surface: [left,top,right,bottom], insets, endButtonBottomGap, corners, buttons: bounds });
}

try {
  for (const { viewport, insets, largeText = false } of scenarios) {
    const { width } = viewport;
    const { context, page, errors } = await openScorecard(viewport, true, insets);
    try {
      const trigger = page.getByTestId('end-round').filter({visible:true});
      if (width === 390 && process.env.SCORECARD_SCREENSHOT) await page.screenshot({ path:process.env.SCORECARD_SCREENSHOT });
      const initial = await savedRound(page);
      const sheet = await openSheet(page, trigger);
      await checkGeometry(page, sheet, largeText, insets);
      if (width === 390 && process.env.SHEET_SCREENSHOT) await page.screenshot({ path:process.env.SHEET_SCREENSHOT });
      await sheet.getByTestId('end-round-cancel').click();
      await sheet.waitFor({state:'hidden'});
      assert.deepEqual(await savedRound(page), initial, 'cancel preserves the entire active card');
      assert.equal(await page.evaluate(() => window.endSheetSaves), 0);

      if (width === 390) {
        await page.getByTestId('round-status-chip').click();
        const status = page.getByTestId('round-status-sheet');
        await openSheet(page, status.getByTestId('end-round'));
        await page.keyboard.press('Escape');
        await sheet.waitFor({state:'hidden'});
        assert.ok(await status.isVisible(), 'Escape keeps the parent status sheet open');
        await page.getByTestId('round-status-done').click();
      }
      await openSheet(page, trigger);
      await sheet.getByTestId('end-round-confirm').evaluate(el => { el.click(); el.click(); });
      await page.waitForFunction(() => window.endSheetSaves > 0);
      await sheet.waitFor({state:'hidden'});
      assert.equal(await page.evaluate(() => window.endSheetSaves), 1, 'repeated activation persists just one terminal card');
      const ended = await savedRound(page);
      assert.equal(ended.status, 'completed');
      assert.equal(ended.completionReason, 'ended_early');
      assert.deepEqual(ended.groups, initial.groups, 'all scores and blanks survive confirmation');
      await page.reload();
      await page.getByTestId('round-status-chip').waitFor();
      assert.equal(await trigger.count(), 0);
      assert.deepEqual(await savedRound(page), ended, 'the same finished card survives a reload');
      if (width === 390) {
        await page.goto(base);
        await page.getByText('FINISHED ROUNDS', { exact: true }).waitFor();
        // The recently ended card remains discoverable even when it was created before three other rounds.
        await page.getByTestId('home-round-' + round.id).click();
      }
      let resume = page.getByTestId('resume-round').filter({ visible: true });
      if (largeText) {
        await page.getByTestId('round-status-chip').click();
        resume = page.getByTestId('round-status-sheet').getByTestId('resume-round');
      }
      await resume.click();
      await page.waitForFunction(id => JSON.parse(localStorage.getItem('snapscore-contests')).state.contests
        .some(c => c.id === id && c.status === 'active'), round.id);
      const resumed = await savedRound(page);
      assert.equal(resumed.completionReason, undefined);
      assert.equal(resumed.endedAt, undefined);
      assert.deepEqual(resumed.groups, initial.groups, 'resume preserves all previously recorded strokes and blanks');
      if (await page.getByTestId('round-status-done').isVisible()) await page.getByTestId('round-status-done').click();
      const name = round.groups[0].players[0].name;
      await page.getByTestId('score-plus-' + name).click();
      await page.waitForFunction(id => JSON.parse(localStorage.getItem('snapscore-contests')).state.contests
        .find(c => c.id === id).groups[0].players[0].scores[0] === 5, round.id);
      await page.reload();
      await trigger.waitFor();
      assert.equal((await savedRound(page)).groups[0].players[0].scores[0], 5, 'edits on the resumed round persist');
      assert.equal(await page.getByTestId('resume-round').count(), 0);
      assert.deepEqual(errors, []);
    } finally { await context.close(); }
  }
  const { context, page, errors } = await openScorecard({width:390,height:844}, false);
  try {
    assert.equal(await page.getByTestId('end-round').count(), 0, 'another golfer cannot end the active scorecard');
    await page.getByTestId('round-status-chip').click();
    await page.getByTestId('round-status-sheet').waitFor();
    assert.equal(await page.getByTestId('end-round').count(), 0, 'status respects the same role');
    assert.equal((await savedRound(page)).status, 'active');
    assert.deepEqual(errors, []);
  } finally { await context.close(); }
  for (const [owner, card] of [
    [false, { ...round, status: 'completed', completionReason: 'ended_early', endedAt: '2026-11-02T12:00:00Z' }],
    [true, { ...round, status: 'completed' }],
    [true, { ...round, status: 'completed', eventKind: 'tournament', isTournament: true }],
  ]) {
    const { context, page } = await openScorecard({width:390,height:844}, owner, noInsets, card);
    try {
      await page.getByTestId('clubhouse-score-plate').waitFor();
      assert.equal(await page.getByTestId('resume-round').count(), 0);
      await page.getByTestId('round-status-chip').click();
      await page.getByTestId('round-status-sheet').waitFor();
      assert.equal(await page.getByTestId('resume-round').count(), 0);
    } finally { await context.close(); }
  }
  console.log('PASS cancel, saved early end, recovery from history and Status, resumed scoring, and organizer permissions');
} finally { await browser.close(); }
