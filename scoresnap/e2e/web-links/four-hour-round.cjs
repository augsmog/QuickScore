const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

// Opt-in release rehearsal. Only browser time and the local auth issuer advance.
// Every golf score, membership, conflict and link revocation uses the real SQL functions.
module.exports = async function fourHourRound({ browser, view, asHost, asAdmin, step, out }) {
  const id = '72000000-0000-4000-8000-000000000084';
  const names = ['Matt', 'Augie', 'Chris', 'Dave'];
  const owner = '71000000-0000-4000-8000-000000000001';
  const card = Object.fromEntries(names.map(name => [name, Array(18).fill(null)]));
  const snapshots = [];
  const cases = [];
  const contexts = [];
  const errors = [];
  const teeTime = Date.now();
  const timeout = 75000;
  const site = 'http://127.0.0.1:54400';
  const output = path.join(out, 'cases.json');
  let writes = 0;

  function record(id, minute, observation, details) {
    cases.push({ id, status: 'pass', minute, observation, details });
    step(id, true, observation);
    writeReport();
  }
  function writeReport() {
    fs.writeFileSync(output, JSON.stringify({ cases, scorecards: snapshots,
      elapsedMinutes: cases.at(-1)?.minute || 0, clock: 'Simulated browser and local auth time. Actual Playwright, local PostgreSQL, and polling.' }, null, 2) + '\n');
  }
  function snapshot() { return JSON.parse(asHost(`select public.fetch_snapshot('${id}')`)); }
  function verifyLedger(minute) {
    const round = snapshot().rounds[0];
    const actual = Object.fromEntries(round.players.map(p => [p.displayName, p.cells.map(c => c.strokes)]));
    assert.deepEqual(actual, card);
    const events = Number(asAdmin(`select count(*) from public.score_events where contest_id='${id}' and cell_version is not null`));
    assert.equal(events, writes);
    const players = names.map(name => ({
      name, scores: actual[name], holesPlayed: actual[name].filter(n => n !== null).length,
      strokes: actual[name].reduce((sum,n) => sum + (n || 0),0),
    }));
    snapshots.push({ minute, scoreEvents: events, players });
  }
  async function at(context, minute) {
    const time = teeTime + minute * 60000;
    await context.setExtraHTTPHeaders({ 'X-Web-Links-Clock': String(time) });
    await context.clock.setFixedTime(new Date(time));
  }
  async function device(route, minute = 0, storageState) {
    const context = await browser.newContext({ ...view, storageState });
    contexts.push(context);
    await at(context, minute);
    const page = await context.newPage();
    const auth = { refresh: 0, signup: 0 };
    page.on('pageerror', error => errors.push(error.message));
    page.on('response', response => {
      if (response.status() === 200 && new URL(response.url()).pathname === '/auth/v1/token') auth.refresh++;
      if (response.status() === 200 && new URL(response.url()).pathname === '/auth/v1/signup') auth.signup++;
    });
    await page.goto(site + route);
    return { page, context, auth };
  }
  async function hole(page, target) {
    const title = page.getByTestId('guest-hole');
    await title.waitFor({ timeout });
    for (let i = 0; i < 18; i++) {
      const n = Number((await title.innerText()).match(/\d+/)[0]);
      if (n === target) return;
      await page.getByTestId(n < target ? 'guest-hole-next' : 'guest-hole-prev').click();
    }
    assert.fail('Could not navigate to hole ' + target);
  }

  writeReport();
  asAdmin(`begin;
    insert into public.contests(id,owner_id,name,course,protocol,sync_enabled,invite_code,event_kind)
      select '${id}',owner_id,'Sunday trip finale',course,1,true,'TRIPRY','ordinary' from public.contests
      where id='72000000-0000-4000-8000-000000000001';
    insert into public.contest_groups(contest_id,round_id,name,sort_order)
      select contest_id,id,'Final group',1 from public.contest_rounds where contest_id='${id}';
    insert into public.contest_players(contest_id,name,handicap,sort_order)
      select '${id}',p.name,0,p.sort_order from public.contest_players p where p.contest_id='72000000-0000-4000-8000-000000000001';
    insert into public.round_player_assignments(contest_id,round_id,group_id,player_id)
      select g.contest_id,g.round_id,g.id,p.id from public.contest_groups g
      join public.contest_players p on p.contest_id=g.contest_id where g.contest_id='${id}'; commit;`);
  const round = snapshot().rounds[0];
  const ids = Object.fromEntries(round.players.map(p => [p.displayName, p.id]));
  const player = asHost(`select public.create_player_link('${id}')`);
  const spectator = asHost(`select public.create_spectator_link('${id}')`);
  function play(cells) {
    const values = cells.map(([name,hole,strokes]) => `('${ids[name]}'::uuid,${hole},${strokes})`).join(',');
    const accepted = asHost(`select string_agg(public.write_score('${id}','${round.id}',p,h,'set',s,0,gen_random_uuid(),'release-round')->>'status',',')
      from (values ${values}) card(p,h,s)`);
    assert.deepEqual(accepted.split(','), cells.map(() => 'accepted'));
    for (const [name,hole,strokes] of cells) card[name][hole-1] = strokes;
    writes += cells.length;
  }
  function playThrough(last) {
    const cells = [];
    for (let h = 1; h <= last; h++) for (const [i,name] of names.entries()) {
      // Dave leaves after 14. Augie picks up on 18; neither score should become a par.
      if (card[name][h-1] !== null || (name === 'Dave' && h > 14) || (name === 'Augie' && h === 18)) continue;
      cells.push([name,h,round.course.holes[h-1].par + [0,1,0,-1,1][(h+i)%5]]);
    }
    play(cells);
  }

  try {
    const [scorer, viewer, byCode] = await Promise.all([device('/p/' + player), device('/r/' + spectator), device('/join/TRIPRY')]);
    await scorer.page.getByTestId('guest-pick-Matt').click();
    await scorer.page.getByTestId('guest-identity').waitFor({ timeout });
    await viewer.page.getByTestId('spectator-title').waitFor({ timeout });
    await byCode.page.getByTestId('watch-title').waitFor({ timeout });
    const members = () => JSON.parse(asHost(`select public.list_player_link_members('${id}')`));
    const actor = members()[0].member_id;
    assert.equal(scorer.auth.signup,1);
    assert.equal(viewer.auth.signup,0);
    playThrough(6);
    verifyLedger(75);
    await at(scorer.context,75);
    await scorer.page.reload();
    await hole(scorer.page,7);

    // Competing inputs: one golfer disagrees, the other independently reports the same score.
    await scorer.context.setOffline(true);
    await scorer.page.getByTestId('guest-plus-Matt').click();
    await scorer.page.getByTestId('guest-row-note-Matt').filter({ hasText:'Not sent yet' }).waitFor();
    await scorer.page.getByTestId('guest-plus-Augie').click();
    await scorer.page.getByTestId('guest-row-note-Augie').filter({ hasText:'Not sent yet' }).waitFor();
    const par = round.course.holes[6].par;
    play([['Matt',7,6],['Augie',7,par]]);
    await at(scorer.context,92);
    await scorer.context.setOffline(false);
    await scorer.page.getByTestId('guest-status').filter({ hasText:'Your unsent edit on hole 7 was not applied' }).waitFor({ timeout });
    assert.equal(await scorer.page.getByTestId('guest-score-Matt').innerText(),'6');
    assert.equal(await scorer.page.getByTestId('guest-score-Augie').innerText(),String(par));
    assert.equal(Number(asAdmin(`select count(*) from public.operation_receipts where contest_id='${id}' and actor='${actor}' and result->>'status'='conflict'`)),2);
    const [adjusted] = await Promise.all([scorer.page.waitForResponse(r => r.url().endsWith('/write_score') && r.status() === 200),
      scorer.page.getByTestId('guest-plus-Augie').click()]);
    assert.equal((await adjusted.json()).status,'accepted');
    card.Augie[6] = par + 1; writes++;
    verifyLedger(92);
    record('shared-offline-conflict',92,'Two stale drafts conflicted. One differed from the organizer’s 6 and one matched par. The phone kept the recorded numbers, and the next intentional edit on the matching cell saved.');

    const persisted = await scorer.context.storageState();
    await scorer.context.close();
    playThrough(13);
    // Restore the closed browser's actual storage. Its one-hour guest token has expired.
    const restored = await device('/p/' + player,191,persisted);
    await restored.page.getByTestId('guest-identity').waitFor({ timeout });
    assert.equal(await restored.page.getByTestId('guest-identity').innerText(),'Scoring as Matt');
    assert.ok(restored.auth.refresh >= 1);
    assert.equal(restored.auth.signup,0);
    assert.deepEqual(members().map(m => m.member_id),[actor]);
    assert.equal(await restored.page.getByTestId('guest-hole').innerText(),'Hole 14');
    verifyLedger(191);
    record('shared-device-rejoin',191,'A closed scorer browser restored its saved session, refreshed an expired token, retained the same membership and opened hole 14 without picking a player again.');

    // Revoke just the printed spectator link; the scorekeeper and watch-code membership stay separate.
    playThrough(16);
    await at(viewer.context,213);
    await at(byCode.context,213);
    assert.equal(await viewer.page.getByTestId('guest-plus-Matt').count(),0);
    assert.equal(await byCode.page.getByTestId('guest-plus-Matt').count(),0);
    assert.equal(asAdmin(`select count(*) from public.contest_memberships where contest_id='${id}' and role='viewer' and status='approved' and player_id is null`),'1');
    asHost(`select public.revoke_spectator_links('${id}')`);
    await viewer.page.getByText('Invalid share link.',{ exact:true }).waitFor({ timeout });
    assert.equal(await viewer.page.getByTestId('guest-board-Matt').count(),0);
    const replacement = asHost(`select public.create_spectator_link('${id}')`);
    const newWatch = await device('/r/' + replacement,213);
    for (const page of [newWatch.page,byCode.page]) await page.getByTestId('guest-board-Matt').filter({ hasText:'thru 16' }).waitFor({ timeout });
    assert.equal(newWatch.auth.signup,0);
    verifyLedger(213);
    record('shared-spectator-revocation',213,'The open revoked link removed its score data. A replacement spectator link required no sign-in and the independent watch code still showed 16 holes, with no scoring controls.');

    playThrough(18);
    await at(restored.context,240);
    await hole(restored.page,7);
    const [changed] = await Promise.all([restored.page.waitForResponse(r => r.url().endsWith('/write_score') && r.status() === 200),
      restored.page.getByTestId('guest-minus-Matt').click()]);
    assert.equal((await changed.json()).status,'accepted');
    card.Matt[6] = 5; writes++;
    verifyLedger(240);
    const history = JSON.parse(asAdmin(`select json_agg(json_build_array(e.actor,e.strokes,e.cell_version) order by e.cell_version)
      from public.score_events e where e.contest_id='${id}' and e.player_id='${ids.Matt}' and e.hole=7`));
    assert.deepEqual(history, [[owner,6,1],[actor,5,2]]);
    assert.deepEqual(card.Dave.slice(14),[null,null,null,null]);
    assert.equal(card.Augie[17],null);
    assert.deepEqual(errors,[]);
    record('shared-authorized-correction',240,'The authenticated scorer corrected 6 to 5. The ledger retained the owner and scorer on versions 1 and 2. All 72 cells matched, including five unplayed holes.');
    const paper = await require('./shared-paper-score.cjs')({ asAdmin, asHost, scorer:actor, owner });
    record('shared-paper-score-sync',240,'A separate shared paper review filled a versioned blank, preserved a competing scorer’s 6, and recovered a lost success response without a second ledger entry.',paper);
  } finally {
    await Promise.all(contexts.map(context => context.close()));
  }
};
