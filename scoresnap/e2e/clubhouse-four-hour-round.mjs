// BASE_URL=<local Expo production web export> OUT_DIR=<artifacts> node e2e/clubhouse-four-hour-round.mjs
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { chromium } from 'playwright';
import { containOffline } from './journeys/offline-containment.mjs';

const base = new URL(process.env.BASE_URL || 'http://127.0.0.1:8161').origin;
const output = process.env.OUT_DIR;
const teeOff = Date.parse('2026-12-05T07:00:00-08:00');
const at = minutes => new Date(teeOff + minutes * 60_000).toISOString();
const names = ['Augie', 'Sam', 'Lee', 'Pat'];
const pars = [4, 4, 5, 3, 4, 3, 4, 5, 4, 4, 4, 3, 5, 4, 5, 3, 4, 4];
const handicaps = [7, 13, 5, 11, 1, 15, 9, 3, 17, 8, 2, 12, 14, 6, 16, 10, 18, 4];
const yards = [400, 520, 380, 180, 440, 170, 420, 540, 400, 380, 430, 160, 510, 450, 520, 175, 410, 440];
// Hole-by-hole gross stroke counts reported by the group after the delay.
const backOfCard = [
  [5, 4, 4, 5], [5, 6, 4, 5], [4, 4, 5, 3], [4, 5, 4, 4], [4, 4, 3, 5], [3, 4, 3, 3],
  [6, 5, 5, 4], [4, 4, 5, 4], [5, 6, 4, 5], [3, 3, 4, 2], [4, 5, 4, 5], [4, 4, 3, 5],
];
const blankScores = () => Array(18).fill(0);
const card = {
  id: 'clubhouse-four-hour',
  name: 'Saturday Round',
  status: 'active',
  eventKind: 'ordinary',
  creatorId: 'anon-four-hour-host',
  localCreator: true,
  joinCode: 'UDAN6N',
  createdAt: at(0),
  betUnit: 5,
  games: ['stroke_play'],
  hasTeams: false,
  gameConfig: {
    rulesVersion: 1,
    inputRulesVersion: 1
  },
  course: {
    name: 'My Course',
    holes: pars.map((par, i) => ({
      num: i + 1,
      par,
      hcp: handicaps[i],
      yards: yards[i]
    }))
  },
  groups: [{
    id: 'four-ball',
    name: 'Group 1',
    players: names.map((name, i) => ({
      id: 'p' + i,
      name,
      host: i === 0,
      handicap: 0,
      scores: blankScores()
    }))
  }]
};
// Only the signed-in local organizer and an entirely blank round are seeded.
// Compare production storage with this separate expected ledger after each hole.
const expected = names.map(blankScores);
const cases = [];
const chronology = [];
const checkpoints = [];
const errors = [];
const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM_PATH || undefined
});
const context = await browser.newContext({
  viewport: {
    width: 390,
    height: 844
  },
  hasTouch: true,
  serviceWorkers: 'block'
});
let page;
let minute = 0;

async function step(id, exercise) {
  const record = {
    id,
    status: 'fail',
    startedAt: at(minute)
  };
  cases.push(record);
  await exercise();
  record.finishedAt = at(minute);
  record.status = 'pass';
  console.log('PASS', id, record.finishedAt);
}

async function time(minutes, event) {
  assert.ok(minutes >= minute, 'round clock advances monotonically');
  minute = minutes;
  await page.clock.setFixedTime(new Date(at(minute)));
  assert.equal(await page.evaluate(() => new Date().toISOString()), at(minute));
  chronology.push({
    time: at(minute),
    event
  });
}

async function launch() {
  page = await context.newPage();
  page.setDefaultTimeout(12_000);
  page.on('pageerror', error => errors.push(error.message));
  await page.clock.setFixedTime(new Date(at(minute)));
  const cdp = await context.newCDPSession(page);
  await cdp.send('Emulation.setSafeAreaInsetsOverride', {
    insets: {
      top: 47,
      right: 0,
      bottom: 34,
      left: 0
    }
  });
  await page.goto(base);
  await page.getByTestId('home-round-' + card.id).click();
  await page.getByTestId('clubhouse-score-plate').waitFor();
}

const testId = id => page.getByTestId(id).filter({ visible: true });
async function ledger(label, status) {
  // Synchronize against asynchronous application writes; fail immediately afterward on any discrepant cell or roster.
  await page.waitForFunction(({ id, scores, status }) => {
    const round = JSON.parse(localStorage.getItem('snapscore-contests')).state.contests.find(c => c.id === id);
    return round.status === status && JSON.stringify(round.groups[0].players.map(p => p.scores)) === JSON.stringify(scores);
  }, {
    id: card.id,
    scores: expected,
    status
  });
  const saved = await page.evaluate(id => JSON.parse(localStorage.getItem('snapscore-contests')).state.contests.find(c => c.id === id), card.id);
  assert.deepEqual(saved.groups, [{
    ...card.groups[0],
    players: card.groups[0].players.map((p, i) => ({
      ...p,
      scores: expected[i]
    }))
  }], label);
  assert.deepEqual(saved.course, card.course, label + ' – course');
  const players = saved.groups[0].players;
  const entered = players.flatMap(player => player.scores).filter(Boolean).length;
  checkpoints.push({
    label, time: at(minute), status: saved.status, entered, blanks: 72 - entered,
    gross: players.map(player => player.scores.reduce((a, b) => a + b, 0)),
  });
  return saved;
}

async function hole(n) {
  await page.getByRole('heading', {
    name: 'Hole ' + n,
    exact: true
  }).waitFor();
}

async function move(from, to) {
  const direction = to < from ? -1 : 1;
  for (let n = from; n !== to; n += direction) {
    await testId(direction === 1 ? 'score-next-hole' : 'score-prev-hole').click();
    await hole(n + direction);
  }
}

async function enter(index, n, strokes) {
  const name = names[index];
  const existing = expected[index][n - 1];
  const par = pars[n - 1];
  if (strokes === 0) {
    assert.ok(existing > 0);
    await testId('score-par-' + name).press('Delete');
  } else {
    if (!existing && strokes === par) await testId('score-par-' + name).click();
    const diff = strokes - (existing || par);
    for (let i = 0; i < Math.abs(diff); i++) await testId('score-' + (diff < 0 ? 'minus-' : 'plus-') + name).click();
  }
  assert.equal(await testId('score-value-' + name).innerText(), strokes ? String(strokes) : '—');
  expected[index][n - 1] = strokes;
}

async function openEnd() {
  await testId('end-round').click();
  const sheet = testId('end-round-sheet');
  await sheet.waitFor();
  return sheet;
}

async function gap(panel, n, name) {
  const review = panel.getByTestId('review-missing-hole-' + n);
  await review.waitFor();
  assert.equal(await review.getAttribute('aria-label'), 'Review hole ' + n);
  const row = await review.evaluate(button => button.parentElement.innerText);
  assert.ok(row.split('\n').includes('Hole ' + n), 'the row identifies the affected hole');
  assert.ok(row.includes('No score for ' + name), 'the same row identifies the affected player');
  return review;
}

async function shot(name) {
  if (!output) return;
  await page.evaluate(async () => {
    await document.fonts.ready;
    await Promise.allSettled(document.getAnimations().filter(a => a.effect?.getComputedTiming().endTime < Infinity).map(a => a.finished));
  });
  await page.screenshot({
    path: path.join(output, name + '.png')
  });
}
try {
  if (output) await mkdir(output, {
    recursive: true
  });
  await containOffline(context, base);
  await context.addInitScript(({ base, card }) => {
    if (location.origin !== base || localStorage.getItem('snapscore-contests')) return;
    const save = (name, state) => localStorage.setItem(name, JSON.stringify({
      version: 0,
      state
    }));
    const user = {
      id: card.creatorId,
      name: 'Augie',
      provider: 'anonymous'
    };
    save('snapscore-auth', {
      session: {
        user
      },
      user,
      isAnonymous: true
    });
    save('snapscore-onboarding', {
      hasCompletedOnboarding: true,
      hasSeenDemo: true
    });
    save('snapscore-contests', {
      contests: [card],
      activeContestId: card.id
    });
  }, {
    base,
    card
  });
  await step('four-hour-tee-off', async () => {
    await launch();
    const release = await page.evaluate(() => ({
      isDev: globalThis.__DEV__ === true,
      scripts: Array.from(document.scripts, s => s.src).filter(Boolean)
    }));
    assert.equal(release.isDev, false);
    assert.ok(release.scripts.some(s => /\/_expo\/static\/js\/web\/[^/?]+-[a-f\d]{32}\.js(?:\?|$)/.test(s)), 'use a fingerprinted Expo release export');
    await hole(1);
    await ledger('blank foursome at tee-off', 'active');
    await time(0, '07:00 Pacific tee-off');
    for (let n = 1; n <= 5; n++) {
      await time(13 * n, 'Group finishes hole ' + n);
      for (let i = 0; i < 4; i++) await enter(i, n, pars[n - 1]);
      await ledger('first five, hole ' + n, 'active');
      await move(n, n + 1);
    }
  });
  await step('four-hour-hole-six-review', async () => {
    await time(77, 'Pat has not reported a score on the par-three sixth');
    for (const [index, strokes] of [5, 3, 3].entries()) await enter(index, 6, strokes);
    const before = await ledger('twenty-three scores and forty-nine blanks', 'active');
    assert.equal(expected.flat().filter(Boolean).length, 23);
    const sheet = await openEnd();
    const panel = sheet.getByTestId('end-round-gaps');
    await gap(panel, 6, 'Pat');
    assert.ok((await panel.innerText()).includes('No scores recorded on holes 7–18.'));
    const bounds = await sheet.boundingBox();
    const end = await sheet.getByTestId('end-round-confirm').boundingBox();
    assert.deepEqual([bounds.x, bounds.width, Math.round(bounds.y + bounds.height)], [0, 390, 844]);
    assert.equal(Math.round(844 - end.y - end.height), 58);
    await shot('clubhouse-end-round');
    await sheet.getByTestId('end-round-cancel').click();
    await sheet.waitFor({ state: 'hidden' });
    assert.deepEqual(await ledger('cancel', 'active'), before);
    await time(80, 'Host reviews Pat’s blank without closing scoring');
    await openEnd();
    await (await gap(panel, 6, 'Pat')).click();
    await sheet.waitFor({ state: 'hidden' });
    await hole(6);
    assert.deepEqual(await ledger('review, no mutation', 'active'), before);
  });
  await step('four-hour-early-end-relaunch', async () => {
    await time(82, 'Weather delay, host ends the round');
    await (await openEnd()).getByTestId('end-round-confirm').click();
    await testId('resume-round').waitFor();
    assert.equal(await testId('score-plus-Pat').count(), 0);
    const closed = await ledger('partial closed card', 'completed');
    assert.equal(closed.completionReason, 'ended_early');
    assert.equal(closed.endedAt, at(82));
    await gap(testId('ended-scorecard-gaps'), 6, 'Pat');
    await shot('clubhouse-resume-round');
    await time(87, 'Organizer relaunches from Finished rounds');
    await page.close();
    await launch();
    assert.deepEqual(await ledger('closing and reopening the app retains every cell', 'completed'), closed);
    await (await gap(testId('ended-scorecard-gaps'), 6, 'Pat')).click();
    await hole(6);
    assert.equal(await testId('score-value-Pat').innerText(), '—');
    assert.equal(await testId('score-par-Pat').count(), 0);
  });
  await step('four-hour-resume-earlier-correction', async () => {
    await time(90, 'Weather clears and organizer resumes from Round status');
    await testId('round-status-chip').click();
    await testId('round-status-sheet').getByTestId('resume-round').click();
    await testId('score-plus-Pat').waitFor();
    const resumed = await ledger('reopened card', 'active');
    assert.equal(resumed.endedAt, undefined);
    assert.equal(resumed.completionReason, undefined);
    assert.equal(resumed.lastEarlyEndAt, at(82));
    assert.equal(resumed.resumedAt, at(90));
    await enter(3, 6, 4);
    await time(94, 'Sam questions the recorded second-hole score');
    await move(6, 2);
    await enter(1, 2, 0);
    await move(2, 1);
    const preReview = await ledger('only Sam’s disputed score was cleared', 'active');
    const sheet = await openEnd();
    await (await gap(sheet.getByTestId('end-round-gaps'), 2, 'Sam')).click();
    await hole(2);
    assert.deepEqual(await ledger('review jumps to earlier hole without filling anything', 'active'), preReview);
    await time(96, 'Sam confirms five strokes on hole two');
    await enter(1, 2, 5);
    await ledger('earlier score corrected', 'active');
    await move(2, 7);
  });
  await step('four-hour-final-card', async () => {
    for (let n = 7; n <= 18; n++) {
      await time(n === 18 ? 238 : 101 + (n - 7) * 13, 'Group finishes hole ' + n);
      const totals = backOfCard[n - 7];
      for (let i = 0; i < 4; i++) await enter(i, n, totals[i]);
      await ledger('actual strokes for hole ' + n, 'active');
      if (n < 18) await move(n, n + 1);
    }
    await time(240, '11:00 Pacific, organizer closes the fully recorded card');
    const sheet = await openEnd();
    assert.equal(await sheet.getByTestId('end-round-gaps').count(), 0, 'a complete card has no missing-score section');
    await sheet.getByTestId('end-round-confirm').click();
    await testId('resume-round').waitFor();
    const final = await ledger('72 confirmed scores at four hours', 'completed');
    assert.equal(final.endedAt, at(240));
    assert.equal(Date.parse(final.endedAt) - Date.parse(final.createdAt), 4 * 60 * 60 * 1000);
    assert.equal(expected.flat().filter(Boolean).length, 72);
    assert.equal(expected[1][1], 5);
    assert.equal(expected[3][5], 4);
    assert.deepEqual(final.groups[0].players.map(player => player.scores.reduce((a, b) => a + b, 0)),
      [76, 78, 71, 74], 'gross totals in roster order');
    await page.reload();
    await testId('resume-round').waitFor();
    assert.deepEqual(await ledger('finished round after relaunch', 'completed'), final);
    assert.deepEqual(errors, []);
  });
} catch (error) {
  const failed = cases.at(-1);
  if (failed) {
    failed.error = String(error);
    failed.pageErrors = errors;
    failed.url = page?.url();
  }
  if (output && page && !page.isClosed()) {
    await page.screenshot({path: path.join(output, 'failure.png'), timeout: 5_000}).catch(() => {});
  }
  throw error;
} finally {
  if (output) await writeFile(path.join(output, 'cases.json'), JSON.stringify({
    cases,
    chronology,
    checkpoints
  }, null, 2) + '\n');
  await browser.close();
}
