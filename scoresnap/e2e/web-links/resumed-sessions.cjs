const assert = require('node:assert/strict');

// Keep the same browser documents for the entire lifecycle. Auth and the realtime
// socket are local stand-ins. Reads, score versions, memberships and writes are PostgreSQL.
module.exports = async function resumedSessions({ browser, view, asAdmin, asHost, step }) {
  const id = '72000000-0000-4000-8000-000000000047';
  asAdmin(`begin;
    insert into public.contests(id, owner_id, name, course, protocol, sync_enabled, invite_code, event_kind)
      select '${id}', owner_id, 'Sunday singles', course, 1, true, 'SUNRES', 'ordinary'
      from public.contests where id='72000000-0000-4000-8000-000000000001';
    insert into public.contest_groups(contest_id, round_id, name, sort_order)
      select '${id}', id, 'Sunday pair', 1 from public.contest_rounds where contest_id='${id}';
    insert into public.contest_players(contest_id, name, handicap, sort_order)
      values ('${id}','Matt',0,1),('${id}','Augie',0,2);
    insert into public.round_player_assignments(contest_id, round_id, group_id, player_id)
      select g.contest_id,g.round_id,g.id,p.id from public.contest_groups g
      join public.contest_players p on p.contest_id=g.contest_id where g.contest_id='${id}';
    commit;`);
  const snapshot = () => JSON.parse(asHost(`select public.fetch_snapshot('${id}')`));
  const score = (name, hole) => snapshot().rounds[0].players.find(p => p.displayName === name).cells[hole - 1].strokes;
  const end = () => JSON.parse(asHost(`select public.end_resumable_casual_round('${id}',${snapshot().revision})`));
  const player = asHost(`select public.create_player_link('${id}')`);
  const spectator = asHost(`select public.create_spectator_link('${id}')`);
  const initial = {eventKind:'ordinary',completed:false, players:['Matt','Augie'].map(displayName => ({displayName,scores:Array(18).fill(0),total:0,toPar:0})),games:[]};
  asHost(`select public.publish_shared_round('${id}','${JSON.stringify(initial)}'::jsonb)`);
  const published = asHost(`select public.create_share_link('${id}')`);
  const contexts = [];
  const pageErrors = [];
  const open = async route => {
    const context = await browser.newContext(view);
    contexts.push(context);
    const page = await context.newPage();
    page.on('pageerror', error => pageErrors.push(error.message));
    await page.goto('http://127.0.0.1:54400' + route);
    return page;
  };
  // Each deadline spans the real fallback polling cadence (the longest is 30s).
  const timeout = 65000;
  const visible = (page, label) => page.getByText(label,{exact:true}).waitFor({timeout});
  const current = async (page, testId) => (await page.getByTestId(testId).innerText()).trim();
  try {
    const [card, board, watcher, mirror, picker] = await Promise.all([
      open('/p/' + player), open('/r/' + spectator), open('/join/SUNRES'), open('/r/' + published), open('/p/' + player),
    ]);
    await card.getByTestId('guest-pick-Matt').click();
    await Promise.all([visible(board,'Round in progress · updates every 10 seconds'),visible(watcher,'Round in progress · you are watching'),
      visible(mirror,'Provisional results · round in progress'),visible(picker,'Who are you?')]);
    await Promise.all([card.waitForResponse(r => r.url().endsWith('/write_score') && r.status() === 200), card.getByTestId('guest-plus-Matt').click()]);
    assert.equal(score('Matt',1),4);
    await card.getByTestId('guest-hole-next').click();
    await card.context().setOffline(true);
    await card.getByTestId('guest-plus-Matt').click();
    await card.getByTestId('guest-row-note-Matt').filter({hasText:'Not sent yet'}).waitFor();
    const first = end();
    await card.context().setOffline(false);
    await Promise.all([visible(card,'Round ended'),visible(board,'Recorded scores'),visible(watcher,'Recorded scores'),visible(mirror,'Recorded scores'),
      visible(picker,'This round is finished or paused, so scores can no longer be entered.')]);
    assert.equal(await current(card,'guest-score-Matt'),'–');
    assert.equal(await card.getByTestId('guest-plus-Matt').isDisabled(),true);
    assert.equal(await card.getByTestId('guest-reopen').count(),0);
    for (const page of [card,board,watcher,mirror,picker]) assert.equal(await page.getByRole('button',{name:/resume round/i}).count(),0);
    assert.equal(score('Matt',1),4); assert.equal(score('Matt',2),null);
    step('host ends early: connected boards and the reconnected scorer show only the recorded card; an unsent draft stays off the card',true);
    const resumed = JSON.parse(asHost(`select public.resume_casual_round('${id}','${first.ended_at}',${snapshot().revision})`));
    assert.equal(resumed.status,'active');
    await Promise.all([visible(board,'Round in progress · updates every 10 seconds'),visible(watcher,'Round in progress · you are watching'),
      visible(mirror,'Provisional results · round in progress'),visible(picker,'Who are you?'),
      card.getByTestId('guest-status').filter({hasText:'Your unsent edit on hole 2 was not applied'}).waitFor({timeout})]);
    assert.equal(await current(card,'guest-score-Matt'),'–');
    assert.equal(await current(card,'guest-identity'),'Scoring as Matt');
    assert.equal(await card.getByTestId('guest-plus-Matt').isEnabled(),true);
    assert.equal(await card.getByTestId('guest-final').count(),0);
    assert.equal(score('Matt',2),null);
    assert.equal(score('Augie',2),null);
    step('same player, roster, watch code, spectator and published link return live after the host resumes; pre-resume offline edit stays unapplied',true);
    await Promise.all([card.waitForResponse(r => r.url().endsWith('/write_score') && r.status() === 200), card.getByTestId('guest-plus-Matt').click()]);
    assert.equal(score('Matt',2),4);
    await Promise.all([board,watcher].map(page => page.getByTestId('guest-board-Matt').filter({hasText:'thru 2'}).waitFor({timeout})));
    await visible(mirror,'8 strokes · 0 · thru 2');
    for (const page of [board,watcher,mirror]) {
      assert.equal(await page.getByTestId('guest-plus-Matt').count(),0);
      assert.equal(await page.getByRole('button',{name:/resume round/i}).count(),0);
    }
    step('fresh post-resume score reaches the server and all three public boards, with watcher and spectator permissions unchanged',true);
    const second = end();
    assert.notEqual(first.ended_at,second.ended_at);
    await Promise.all([visible(card,'Round ended'),visible(board,'Recorded scores'),visible(watcher,'Recorded scores'),visible(mirror,'Recorded scores')]);
    assert.equal(await current(card,'guest-score-Matt'),'4');
    assert.equal(await current(card,'guest-score-Augie'),'–');
    assert.equal(await card.getByTestId('guest-plus-Matt').isDisabled(),true);
    assert.equal(score('Matt',2),4); assert.equal(score('Augie',2),null);
    assert.deepEqual(pageErrors,[]);
    step('second host end locks the same scorer, retains both recorded holes and leaves the other player blank',true);
  } finally { await Promise.all(contexts.map(context => context.close())); }
};
