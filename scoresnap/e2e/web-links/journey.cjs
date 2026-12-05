// Two browsers with no account join by player link and keep score, and a third watches by
// spectator link. The server is the local throwaway database through bridge.cjs. Static
// files are served file-first, then by the site's _redirects rules, with no catch-all.
const http = require('http'), fs = require('fs'), path = require('path');
const { execFileSync } = require('child_process');
const playwright = require('playwright');
// Browser matrix (AUG-1720 W13): WIDTH and HEIGHT set the screen; BROWSER picks chromium (default), webkit or firefox.
const WIDTH = Number(process.env.WIDTH || 390), HEIGHT = Number(process.env.HEIGHT || 844);
const VIEW = { viewport: { width: WIDTH, height: HEIGHT }, deviceScaleFactor: 2 };
const engine = playwright[process.env.BROWSER || 'chromium'];
if (!engine) { console.error('BROWSER must be chromium, webkit or firefox'); process.exit(2); }
// Sideways overflow: the page is wider than the screen, so something is cut off or needs a sideways scroll.
const overflow = page => page.evaluate(() => { const e = document.scrollingElement; return Math.max(0, e.scrollWidth - window.innerWidth); });
// The smallest tappable control on the page, in CSS pixels (buttons and links a finger must hit).
const smallestTarget = page => page.evaluate(() => { let min = null; for (const el of document.querySelectorAll('[role="button"],button,a[href],input')) { const r = el.getBoundingClientRect(); if (r.width < 1 || r.height < 1) continue; const d = Math.min(r.width, r.height); if (min === null || d < min.size) min = { size: Math.round(d * 10) / 10, what: (el.getAttribute('aria-label') || el.textContent || el.tagName).trim().slice(0, 30) }; } return min; });
const fits = [];
async function checkFit(page, name) { const over = await overflow(page), small = await smallestTarget(page); fits.push({ name, over, small }); }
const DIST = process.argv[2], TOKEN = (process.env.PLAYER_TOKEN || '').trim();
const OUT = process.env.OUT_DIR || require('os').tmpdir();
if (!DIST || !/^[a-f0-9]{64}$/.test(TOKEN)) { console.error('usage: PLAYER_TOKEN=<64 hex> node journey.cjs <dist-site folder>'); process.exit(2); }
const DB = process.env.WEB_LINKS_DB || 'postgresql://postgres@127.0.0.1:54777/postgres';
// How to run psql: set by run.sh (a local psql, or one inside a container when this machine has none).
const PSQL = process.env.WEB_LINKS_PSQL ? JSON.parse(process.env.WEB_LINKS_PSQL) : ['psql', DB];
const asHost = sql => execFileSync(PSQL[0], [...PSQL.slice(1), '-X', '-q', '-At', '-v', 'ON_ERROR_STOP=1'], { encoding: 'utf8', input: `begin; set local role authenticated; set local request.jwt.claims='{"sub":"71000000-0000-4000-8000-000000000001","is_anonymous":false,"role":"authenticated"}'; ${sql}; commit;` }).trim();
const rules = fs.readFileSync(path.join(DIST, '_redirects'), 'utf8').trim().split('\n').map(l => l.split(/\s+/));
const file = p => fs.existsSync(p) && fs.statSync(p).isFile() ? p : null;
function resolve(url) {
  const clean = decodeURIComponent(url.split('?')[0]);
  const direct = file(path.join(DIST, clean)) || file(path.join(DIST, clean, 'index.html')) || file(path.join(DIST, clean + '.html'));
  if (direct) return direct;
  for (const [from, to, code] of rules) if (code === '200' && clean.startsWith(from.replace('*', ''))) return resolve(to);
  return null;
}
const web = http.createServer((q, s) => { const f = resolve(q.url); if (!f) { s.statusCode = 404; return s.end('not found'); } s.setHeader('content-type', ({ '.html': 'text/html', '.js': 'application/javascript', '.css': 'text/css' })[path.extname(f)] || 'application/octet-stream'); fs.createReadStream(f).pipe(s); }).listen(54400, '127.0.0.1');
const steps = [];
const step = (name, ok, detail = '') => { steps.push(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`); if (!ok) throw Error(name + ' ' + detail); };
const asAdmin = sql => execFileSync(PSQL[0], [...PSQL.slice(1), '-X', '-q', '-At', '-v', 'ON_ERROR_STOP=1'], { encoding: 'utf8', input: sql }).trim();
const hole1 = () => JSON.parse(asHost(`select public.fetch_snapshot('72000000-0000-4000-8000-000000000001')`)).rounds[0].players.map(p => `${p.displayName}:${p.cells[0].strokes ?? '-'}`).join(' ');
const holeOf = (name, n) => JSON.parse(asHost(`select public.fetch_snapshot('72000000-0000-4000-8000-000000000001')`)).rounds[0].players.find(p => p.displayName === name).cells[n - 1].strokes;
// Reopen the page and move to a hole; the card opens on the first unfinished hole.
async function onHole(page, n) {
  await page.reload(); await page.getByTestId('guest-hole').waitFor({ timeout: 20000 });
  for (let i = 0; i < 20; i++) {
    const now = Number((await page.getByTestId('guest-hole').innerText()).replace(/\D/g, ''));
    if (now === n) return;
    await page.getByTestId(now > n ? 'guest-hole-prev' : 'guest-hole-next').click();
  }
  throw Error('could not reach hole ' + n);
}
const text = async (page, id) => (await page.getByTestId(id).first().innerText()).replace(/\s+/g, ' ').trim();
(async () => {
  // PW_CHROMIUM: path to a Chromium binary, for machines where the project's Playwright has no browser downloaded.
  const browser = await engine.launch(process.env.PW_CHROMIUM && !process.env.BROWSER ? { executablePath: process.env.PW_CHROMIUM } : {});
  // Every request any guest page makes, to anywhere but this site and its backend (AUG-1777).
  const outside = new Set(); const newContext = browser.newContext.bind(browser);
  browser.newContext = async options => { const context = await newContext(options); context.on('request', r => { const u = new URL(r.url()); if (/^https?:$/.test(u.protocol) && u.hostname !== '127.0.0.1') outside.add(u.host + u.pathname.slice(0, 40)); }); return context; };
  const open = async label => {
    const context = await browser.newContext(VIEW);
    const page = await context.newPage(); const errors = [];
    page.on('pageerror', e => errors.push(String(e).slice(0, 160)));
    await page.goto(`http://127.0.0.1:54400/p/${TOKEN}`);
    return { page, errors, label };
  };
  try {
    const A = await open('A');
    await A.page.getByText('Who are you?').waitFor({ timeout: 20000 });
    step('browser A, no account: link opens the roster', true, (await A.page.locator('body').innerText()).replace(/\s+/g, ' ').slice(0, 110));
    await A.page.screenshot({ path: path.join(OUT, 'web-links-1-pick.png') });
    await checkFit(A.page, 'who are you');
    await A.page.getByTestId('guest-pick-Matt').click();
    await A.page.getByTestId('guest-hole').waitFor({ timeout: 20000 });
    step('A picks Matt and is in with no approval', (await text(A.page, 'guest-identity')) === 'Scoring as Matt', await text(A.page, 'guest-hole'));
    step('A sees the whole of Group A and nobody from Group B', await A.page.getByTestId('guest-plus-Augie').count() === 1 && await A.page.getByTestId('guest-plus-Chris').count() === 0);
    await checkFit(A.page, 'scorecard');
    await A.page.getByTestId('guest-plus-Matt').click();
    await A.page.waitForFunction(() => document.querySelector('[data-testid="guest-score-Matt"]')?.textContent === '4');
    await A.page.getByTestId('guest-minus-Matt').click();
    await A.page.waitForFunction(() => document.querySelector('[data-testid="guest-score-Matt"]')?.textContent === '3');
    await A.page.getByTestId('guest-plus-Augie').click();
    await A.page.waitForTimeout(2500);
    step('A enters Matt 3 and Augie 4 on hole 1', (await text(A.page, 'guest-score-Matt')) === '3' && (await text(A.page, 'guest-score-Augie')) === '4');
    await A.page.screenshot({ path: path.join(OUT, 'web-links-2-card.png') });
    const cells = () => JSON.parse(asHost(`select public.fetch_snapshot('72000000-0000-4000-8000-000000000001')`)).rounds[0].players.map(p => `${p.displayName}:${p.cells[0].strokes ?? '-'}`).join(' ');
    step('the organizer\'s view of the server has A\'s scores', cells().startsWith('Matt:3 Augie:4'), cells());

    const B = await open('B');
    await B.page.getByTestId('guest-pick-Chris').click({ timeout: 20000 });
    await B.page.getByTestId('guest-hole').waitFor({ timeout: 20000 });
    await B.page.getByTestId('guest-plus-Chris').click();
    await B.page.waitForFunction(() => document.querySelector('[data-testid="guest-score-Chris"]')?.textContent === '4');
    await B.page.getByTestId('guest-plus-Dave').click();
    await B.page.waitForFunction(() => document.querySelector('[data-testid="guest-score-Dave"]')?.textContent === '4');
    await B.page.getByTestId('guest-plus-Dave').click();
    await B.page.waitForTimeout(2500);
    step('browser B, a second guest, keeps Group B: Chris 4, Dave 5', (await text(B.page, 'guest-score-Dave')) === '5', cells());
    await B.page.getByTestId('guest-tab-board').click();
    await B.page.getByTestId('guest-board-Matt').waitFor();
    step('B\'s leaderboard shows the score A entered', (await text(B.page, 'guest-board-Matt')).includes('-1'), await text(B.page, 'guest-board-Matt'));
    const net = await text(B.page, 'guest-net-Matt');
    step('B sees the money: Matt is up, Dave is down (amounts come from the app\'s own settlement engine)', /\+\$\d/.test(net) && (await text(B.page, 'guest-net-Dave')).includes('−$'), `${net} | ${await text(B.page, 'guest-net-Dave')}`);
    await B.page.screenshot({ path: path.join(OUT, 'web-links-3-board.png'), fullPage: true });
    await checkFit(B.page, 'leaderboard and money');

    // A spectator: a third browser with the spectator link. No sign-in, no way to score.
    const before = (await (await fetch('http://127.0.0.1:54399/__calls')).json()).filter(c => c === 'guest sign-in').length;
    const watch = asHost(`select public.create_spectator_link('72000000-0000-4000-8000-000000000001')`);
    const context = await browser.newContext(VIEW);
    const C = await context.newPage(); const cErrors = []; C.on('pageerror', e => cErrors.push(String(e).slice(0, 160)));
    await C.goto(`http://127.0.0.1:54400/r/${watch}`);
    await C.getByTestId('spectator-title').waitFor({ timeout: 20000 });
    const after = (await (await fetch('http://127.0.0.1:54399/__calls')).json()).filter(c => c === 'guest sign-in').length;
    step('browser C, spectator link: board opens with no sign-in', after === before, await text(C, 'spectator-title'));
    step('spectator sees the same scores and money as the players', (await text(C, 'guest-board-Matt')).includes('-1') && (await text(C, 'guest-net-Matt')) === net, `${await text(C, 'guest-board-Matt')} | ${await text(C, 'guest-net-Matt')}`);
    step('spectator page has no score buttons and no chat', await C.getByTestId('guest-plus-Matt').count() === 0 && !(await C.locator('body').innerText()).includes('Round chat'));
    await C.screenshot({ path: path.join(OUT, 'web-links-5-spectator.png'), fullPage: true });
    const members = JSON.parse(asHost(`select public.list_player_link_members('72000000-0000-4000-8000-000000000001')`));
    step('the organizer\'s list shows both web scorers and their cards', members.length === 2, members.map(m => `${m.player_name}/${m.groups[0].name}`).join(', '));
    step('no page errors for the spectator', cErrors.length === 0, cErrors.join(' | '));

    // Two people on one card. D joins Group A after A, so A is the group's scorekeeper.
    const D = await open('D');
    await D.page.getByTestId('guest-pick-Augie').click({ timeout: 20000 });
    await D.page.getByTestId('guest-hole').waitFor({ timeout: 20000 });
    await onHole(D.page, 1);
    await D.page.getByTestId('guest-plus-Matt').click();
    await D.page.waitForTimeout(2500);
    step('D changes a score A entered: it is flagged, and the entered score still counts', holeOf('Matt', 1) === 3 && (await text(D.page, 'guest-row-note-Matt')).includes('your change is waiting'), `server Matt hole 1 = ${holeOf('Matt', 1)} | ${await text(D.page, 'guest-row-note-Matt')}`);
    await D.page.screenshot({ path: path.join(OUT, 'web-links-6-flag-waiting.png') });
    await onHole(A.page, 1);
    await A.page.getByTestId('guest-flag-Matt-1').waitFor({ timeout: 20000 });
    await checkFit(A.page, 'scorecard with a change to decide');
    step('A, the group scorekeeper, sees the flag', true, await text(A.page, 'guest-flag-Matt-1'));
    await A.page.screenshot({ path: path.join(OUT, 'web-links-7-flag-decide.png') });
    await A.page.getByTestId('guest-flag-deny-Matt-1').click();
    await A.page.getByTestId('guest-flag-Matt-1').waitFor({ state: 'detached', timeout: 20000 });
    step('A denies: the score stays, the flag is gone', holeOf('Matt', 1) === 3);
    await onHole(D.page, 1);
    step('D no longer sees a waiting change after the denial', !(await text(D.page, 'guest-row-note-Matt')).includes('waiting'), await text(D.page, 'guest-row-note-Matt'));
    await D.page.getByTestId('guest-plus-Matt').click();
    await D.page.waitForTimeout(2500);
    await onHole(A.page, 1);
    await A.page.getByTestId('guest-flag-accept-Matt-1').click({ timeout: 20000 });
    await A.page.getByTestId('guest-flag-Matt-1').waitFor({ state: 'detached', timeout: 20000 });
    step('D asks again and A accepts: the proposed score now counts', holeOf('Matt', 1) === 4, `server Matt hole 1 = ${holeOf('Matt', 1)}`);
    // Reconcile: A edits the score to what D asked for, and the flag drops by itself.
    await onHole(A.page, 2);
    await A.page.getByTestId('guest-plus-Matt').click();
    await A.page.waitForFunction(() => document.querySelector('[data-testid="guest-score-Matt"]')?.textContent === '4');
    await A.page.waitForTimeout(1500);
    await onHole(D.page, 2);
    await D.page.getByTestId('guest-plus-Matt').click();
    await D.page.waitForTimeout(2500);
    const pendingBefore = Number(asAdmin(`select count(*) from public.score_flags where status='pending'`));
    await onHole(A.page, 2);
    await A.page.getByTestId('guest-flag-Matt-2').waitFor({ timeout: 20000 });
    await A.page.getByTestId('guest-plus-Matt').click();
    await A.page.waitForFunction(() => document.querySelector('[data-testid="guest-score-Matt"]')?.textContent === '5');
    await A.page.waitForTimeout(2500);
    step('A edits the score to match what D asked for: the flag clears by itself', pendingBefore === 1 && Number(asAdmin(`select count(*) from public.score_flags where status='pending'`)) === 0 && holeOf('Matt', 2) === 5,
      `pending flags ${pendingBefore} -> ${asAdmin(`select count(*) from public.score_flags where status='pending'`)}; statuses: ${asAdmin(`select string_agg(status, ',' order by created_at) from public.score_flags`)}`);

    // The 6-letter code on the website: watch only. First through the home page's box.
    const eContext = await browser.newContext(VIEW);
    const E = await eContext.newPage(); const eErrors = []; E.on('pageerror', e => eErrors.push(String(e).slice(0, 160)));
    await E.goto('http://127.0.0.1:54400/');
    await E.screenshot({ path: path.join(OUT, 'web-links-8-home-join-box.png') });
    await E.locator('#join-code').fill('satfor');
    await E.getByRole('button', { name: 'Watch the round' }).click();
    await E.getByTestId('watch-title').waitFor({ timeout: 30000 });
    step('home page box + code: a visitor watches the round', (await text(E, 'watch-title')) === 'Saturday foursome' && (await text(E, 'guest-board-Matt')).length > 0, `${new URL(E.url()).pathname} | ${await text(E, 'guest-board-Matt')} | ${await text(E, 'guest-net-Matt')}`);
    step('watching by code gives no way to score', await E.getByTestId('guest-plus-Matt').count() === 0 && await E.getByTestId('guest-tab-card').count() === 0);
    await E.screenshot({ path: path.join(OUT, 'web-links-9-watch-by-code.png'), fullPage: true });
    await E.goto('http://127.0.0.1:54400/join/NOSUCH');
    await E.getByTestId('watch-error').waitFor({ timeout: 20000 });
    step('a wrong code gets a plain message', true, await text(E, 'watch-error'));
    step('no page errors for the code watcher', eErrors.length === 0, eErrors.join(' | '));

    // Poor signal (AUG-1775): cut the network, enter a score, reconnect. Nothing may be lost silently.
    await onHole(B.page, 2);
    await B.page.context().setOffline(true);
    await B.page.getByTestId('guest-plus-Chris').click();
    await B.page.waitForTimeout(3000);
    const offShown = await text(B.page, 'guest-score-Chris'), offSaid = (await B.page.getByTestId('guest-status').count()) ? await text(B.page, 'guest-status') : '(no message)';
    step('signal cut: the score stays on the page and the card says it is not sent yet', offShown === '4' && /not sent/i.test(offSaid) && (await text(B.page, 'guest-row-note-Chris')) === 'Not sent yet' && holeOf('Chris', 2) == null, `shown ${offShown} | "${offSaid}" | row "${await text(B.page, 'guest-row-note-Chris')}" | server ${holeOf('Chris', 2)}`);
    await B.page.screenshot({ path: path.join(OUT, 'web-links-3b-offline.png') });
    await B.page.context().setOffline(false);
    let sent = null; for (let i = 0; i < 40 && sent !== 4; i++) { await B.page.waitForTimeout(1000); sent = holeOf('Chris', 2); }
    step('signal back: the score is sent without another tap', sent === 4 && (await text(B.page, 'guest-score-Chris')) === '4', `server ${sent}`);

    // The organizer changes a score (as the phone would); A sees it after reopening the page.
    asHost(`select public.write_score('72000000-0000-4000-8000-000000000001','75000000-0000-4000-8000-000000000001','73000000-0000-4000-8000-000000000002',1,'set',6,1,gen_random_uuid(),'host')`);
    await A.page.reload();
    await A.page.getByTestId('guest-hole').waitFor({ timeout: 20000 });
    step('A reopens the page: still Matt, no re-pick', (await text(A.page, 'guest-identity')) === 'Scoring as Matt');
    await A.page.getByTestId('guest-hole-prev').click().catch(() => {});
    const augie = async () => { for (let i = 0; i < 3; i++) { if ((await text(A.page, 'guest-hole')) === 'Hole 1') break; await A.page.getByTestId('guest-hole-prev').click(); } return text(A.page, 'guest-score-Augie'); };
    step('a score changed by the organizer shows in browser A', (await augie()) === '6', `Augie hole 1 = ${await augie()}`);

    // The organizer finalizes. It looks final at once; for one hour a scorer can reopen to fix.
    asAdmin(`update public.contests set status='completed' where id='72000000-0000-4000-8000-000000000001'`);
    await onHole(A.page, 3);
    await A.page.getByTestId('guest-final').waitFor({ timeout: 20000 });
    step('after finalizing, A sees the round as final and cannot score', (await text(A.page, 'guest-final')).includes('Round finalized') && await A.page.getByTestId('guest-plus-Matt').isDisabled(), await text(A.page, 'guest-final'));
    await A.page.screenshot({ path: path.join(OUT, 'web-links-10-finalized.png') });
    await A.page.getByTestId('guest-reopen').click();
    await A.page.waitForFunction(() => document.querySelector('[data-testid="guest-final"]')?.textContent.includes('Reopened'));
    await A.page.getByTestId('guest-plus-Matt').click();
    await A.page.waitForTimeout(2500);
    // Hole 3 is a par 3 in the seeded course, so + enters 3.
    step('A reopens and fixes a score; the round still reads as final on the server', holeOf('Matt', 3) === 3 && JSON.parse(asHost(`select public.fetch_snapshot('72000000-0000-4000-8000-000000000001')`)).completed === true, `server Matt hole 3 = ${holeOf('Matt', 3)}`);
    asAdmin(`update public.contest_finalizations set finalized_at=now()-interval '61 minutes' where contest_id='72000000-0000-4000-8000-000000000001'`);
    await onHole(D.page, 3);
    await D.page.getByTestId('guest-reopen').click();
    await D.page.getByRole('alert').first().waitFor({ timeout: 20000 });
    step('after the hour, reopening is refused with a plain message', (await D.page.getByRole('alert').first().innerText()).includes('locked'), (await D.page.getByRole('alert').first().innerText()).replace(/\s+/g, ' '));

    // Organizer ends web access: the next action in the browser is refused and says why.
    asHost(`select public.revoke_player_links('72000000-0000-4000-8000-000000000001')`);
    await B.page.reload();
    await B.page.getByTestId('guest-error').waitFor({ timeout: 20000 });
    step('after the organizer ends the links, B is told so', true, await text(B.page, 'guest-error'));
    await B.page.screenshot({ path: path.join(OUT, 'web-links-4-ended.png') });
    step('scores entered on the web stay after access ends', cells().includes('Chris:4 Dave:5'), cells());
    await require('./resumed-sessions.cjs')({ browser, view: VIEW, asAdmin, asHost, step });
    if (process.env.RELEASE_ROUND_SIM === '1') {
      await require('./four-hour-round.cjs')({ browser, view: VIEW, asAdmin, asHost, step, out: OUT });
    }
    step(`at ${WIDTH}x${HEIGHT} nothing is cut off sideways on any guest page`, fits.every(f => f.over === 0), fits.map(f => `${f.name}: ${f.over}px over`).join(' | '));
    step(`at ${WIDTH}x${HEIGHT} every button is at least 44 across`, fits.every(f => !f.small || f.small.size >= 44), fits.map(f => `${f.name}: smallest ${f.small ? f.small.size + ' ("' + f.small.what + '")' : 'none'}`).join(' | '));
    step('guest pages load nothing from outside: no payment scripts, no analytics', outside.size === 0, [...outside].join(' | '));
    step('no page errors in the player browsers', A.errors.length + B.errors.length + D.errors.length === 0, [...A.errors, ...B.errors, ...D.errors].join(' | '));
  } catch (e) { steps.push('STOPPED: ' + String(e.message).slice(0, 300)); process.exitCode = 1; }
  console.log(steps.join('\n'));
  console.log('server calls:', (await (await fetch('http://127.0.0.1:54399/__calls')).json()).reduce((m, c) => { const k = c.replace(/ ok$/, ''); m[k] = (m[k] || 0) + 1; return m; }, {}));
  await browser.close(); web.close();
})();
