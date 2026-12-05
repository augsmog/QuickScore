const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

module.exports = async function sharedPaperScore({ asAdmin, asHost, scorer, owner }) {
  require('tsx/cjs');
  const { reviewedScoreWrites } = require('../../src/services/reviewed-score-sync.ts');
  const { scoreOutbox } = require('../../src/services/score-outbox.ts');
  const { restoreOwnerContest } = require('../../src/services/restore-owner-contest.ts');
  const id = '72000000-0000-4000-8000-000000000085';
  const fetchSnapshot = () => JSON.parse(asHost(`select public.fetch_snapshot('${id}')`));
  const asScorer = sql => asAdmin(`begin; set local role authenticated;
    set local request.jwt.claims='${JSON.stringify({ sub:scorer, role:'authenticated', is_anonymous:true })}'; ${sql}; commit;`);
  // Use real host enrollment to generate remote UUIDs from the original device's IDs.
  asAdmin(`insert into public.contests(id,owner_id,name,course,protocol,sync_enabled,invite_code,event_kind)
    select '${id}',owner_id,'Paper recovery round',course,1,true,'PAPRQA','ordinary'
    from public.contests where id='72000000-0000-4000-8000-000000000001';`);
  const bundle = { local_id:'paper-round', number:1, name:'Paper round', groups:[{
    local_id:'pair', name:'Paper pair', players:['Ada','Bea'].map(name => ({ local_id:name.toLowerCase(),name,handicap:0 })),
  }] };
  asHost(`select public.sync_round_bundle('${id}','${JSON.stringify(bundle)}'::jsonb)`);
  const round = fetchSnapshot().rounds[0];
  const ada = round.players.find(p => p.displayName === 'Ada').id;
  const bea = round.players.find(p => p.displayName === 'Bea').id;
  const playerLink = asHost(`select public.create_player_link('${id}')`);
  asScorer(`select public.join_player_link('${playerLink}','${bea}')`);

  // Each transaction uses the same RPC, actor role, immutable operation ID and expected version as the app.
  function write(run, args) {
    const values = [args.contest_id,args.round_id,args.player_id,args.hole,args.action,args.strokes,args.expected_version,args.op_id,args.request_hash];
    const sqlValues = values.map(v => v === null ? 'null' : typeof v === 'number' ? v : "'" + String(v).replaceAll("'","''") + "'");
    return JSON.parse(run(`select public.write_score(${sqlValues.join(',')})`));
  }
  function enter(run, player_id, hole, strokes, expected_version) {
    const op_id = randomUUID();
    const result = write(run, { contest_id:id, round_id:round.id, player_id, hole, action: strokes === null ? 'clear' : 'set',
      strokes, expected_version, op_id, request_hash:op_id });
    assert.equal(result.status,'accepted');
  }
  enter(asHost,ada,1,5,0); // Already accepted and outside this review.
  enter(asHost,ada,5,3,0);
  enter(asHost,ada,5,null,1); // A real erased score is blank at version 2.

  const snapshot = fetchSnapshot();
  const contest = restoreOwnerContest(snapshot);
  const membership = {role:'host',status:'approved',player_id:null};
  const plan = reviewedScoreWrites(contest,contest.id,[{playerId:'ada',holeIndex:4,strokes:4},
    {playerId:'bea',holeIndex:4,strokes:7}],{membership,snapshot},true,randomUUID);
  assert.deepEqual(plan.scores.map(q => [q.draft.round_id,q.draft.player_id,q.draft.hole,q.expected]),
    [[round.id,ada,5,2],[round.id,bea,5,0]]);
  const dir = await fs.mkdtemp(path.join(os.tmpdir(),'snapscore-paper-outbox-'));
  const storage = {
    async getItem(key) { try { return await fs.readFile(path.join(dir,key),'utf8'); } catch (e) { if (e.code === 'ENOENT') return null; throw e; } },
    async setItem(key,value) { const file = path.join(dir,key); await fs.writeFile(file+'.pending',value); await fs.rename(file+'.pending',file); },
  };
  let loseReceipt = true;
  const attempts = [];
  const openBox = () => scoreOutbox(storage,owner,randomUUID,async args => {
    const receipt = write(asHost,args);
    attempts.push({ operation:args.op_id, status:receipt.status, version:receipt.version });
    if (loseReceipt) { loseReceipt = false; throw Error('Simulated loss of accepted response'); }
    return receipt;
  });
  try {
    const box = openBox();
    const [first,second] = await box.enqueueReviewed(plan.scores);
    enter(asScorer,bea,5,6,0); // The other golfer reaches the second blank after review.
    await assert.rejects(box.replay(), /Simulated loss of accepted response/);
    const recovered = openBox(); // Recover the actual persisted envelope, including its materialized request.
    await recovered.replay();
    const held = (await recovered.inspect()).entries;
    assert.equal(held.length,1);
    assert.equal(held[0].localEdit,plan.scores[1].localEdit);
    assert.equal(held[0].state,'conflict');
    assert.equal(held[0].receipt.strokes,6);
    await recovered.replay();
    await recovered.resolve(second,'keep-current',true);
    await recovered.replay();
    assert.equal((await recovered.inspect()).entries.length,0);
    assert.deepEqual(attempts, [{operation:first,status:'accepted',version:3},{operation:first,status:'accepted',version:3},
      {operation:second,status:'conflict',version:1}]);

    const final = fetchSnapshot().rounds[0];
    const expected = {Ada:Array(18).fill(null),Bea:Array(18).fill(null)};
    expected.Ada[0]=5; expected.Ada[4]=4; expected.Bea[4]=6;
    assert.deepEqual(Object.fromEntries(final.players.map(p => [p.displayName,p.cells.map(c => c.strokes)])),expected);
    const events = JSON.parse(asAdmin(`select json_agg(json_build_array(p.name,e.hole,e.cell_version,e.action,e.strokes,e.actor)
      order by p.name,e.hole,e.cell_version) from public.score_events e join public.contest_players p on p.id=e.player_id
      where e.contest_id='${id}' and e.cell_version is not null`));
    assert.deepEqual(events,[['Ada',1,1,'set',5,owner],['Ada',5,1,'set',3,owner],['Ada',5,2,'clear',null,owner],
      ['Ada',5,3,'set',4,owner],['Bea',5,1,'set',6,scorer]]);
    assert.equal(asAdmin(`select count(*) from public.operation_receipts where contest_id='${id}' and op_id in ('${first}','${second}')`),'2');
    return { reviewed:2, accepted:1, conflicts:1, replayedLostReceipt:1, ledgerEvents:events.length, untouchedBlanks:33,
      finalScores:expected };
  } finally { await fs.rm(dir,{recursive:true,force:true}); }
};
