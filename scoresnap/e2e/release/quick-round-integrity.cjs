// Explicit release gate. Each phase is a new Node process reading the previous
// one's disk-backed AsyncStorage. The clock advances without waiting four hours.
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { mock } = require('node:test');
const loadTs = require('../../tests/helpers/load-ts.cjs');

const app = path.resolve(__dirname, '../..');
const tee = Date.parse('2026-12-05T16:00:00Z');
const seeds = [0, 1, 17, 2027, 65537, 90210];
const players = ['Ari', 'Jo'];
const ids = ['quick-nine-cold-start', 'quick-nine-atomic-input', 'quick-nine-overdue-undo', 'quick-nine-final-money', 'quick-nine-validation-finale'];
const minute = n => tee + n * 60000;
const iso = n => new Date(minute(n)).toISOString();
const roundId = seed => 'quick-nine-' + seed;

// Two guaranteed boundary rounds (tied everywhere / one player wins every
// hole), then reproducible varied cards. Leave the last two holes as a carry
// followed by an outright win to exercise the scheduled finishing boundary.
function cardScores(seed, index) {
  let state = seed + 331 * index;
  return Array.from({ length: 9 }, (_, i) => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    if (seed === 0) return 4;
    if (seed === 1) return i === 7 ? 4 : 4 + index;
    return i === 7 ? 4 : i === 8 ? 3 + index : 3 + (state >>> 16) % 5;
  });
}
function fixture(seed) {
  return {
    id: roundId(seed), name: 'Nine at North', status: 'active', createdAt: iso(0), betUnit: 2,
    course: { name: 'North nine', holes: Array.from({ length:9 }, (_, i) => ({ num:i+1, par:4, hcp:i+1, yards:345 })) },
    games: ['stroke_play', 'skins_carry'], gameConfig: { rulesVersion:1, skinsMode:'gross' }, hasTeams:false,
    groups: [{id:'g', name:'Group', players: players.map(name => ({id:name,name,handicap:0,scores:Array(9).fill(0)}))}],
  };
}
function boot(dir) {
  const storage = {
    getItem: async key => fs.existsSync(path.join(dir,key)) ? fs.readFileSync(path.join(dir,key),'utf8') : null,
    setItem: async (key,data) => {
      const file = path.join(dir,key);
      fs.writeFileSync(file+'.writing',data);
      fs.renameSync(file+'.writing',file);
    },
    removeItem: async key => { fs.rmSync(path.join(dir,key),{force:true}); },
  };
  let actor = 'owner';
  const load = loadTs({
    '@react-native-async-storage/async-storage': {default: storage},
    '../config/auth': {REAL_AUTH_CONFIGURED:false},
    './auth-store': {useAuthStore:{getState:() => ({session:{user:{id:actor}},user:{id:actor},isAnonymous:true})}},
    './guest-store': {useGuestStore:{getState:() => ({bindings:[]})}},
    './online-store': {useOnlineStore:{getState:() => ({events:{}})}},
    './scan-store': {useScanStore:{getState:() => ({tier:'free'})}},
    '../services/tournament-sync': {},
  });
  const store = load(path.join(app,'src/stores/contest-store.ts')).useContestStore;
  const engine = load(path.join(app,'src/engine/contest-results.ts'));
  return {store, engine, setActor:id=>{actor=id;}, saved:id=>store.getState().contests.find(c=>c.id===id)};
}

function assertCells(round, seed, through) {
  for (const [i,player] of round.groups[0].players.entries()) {
    assert.deepEqual(player.scores, cardScores(seed,i).map((n, h) => h < through ? n : 0), round.id+' '+player.name);
  }
}
function enter(state,seed,from,to) {
  for (let h=from; h<=to; h++) {
    for (const [i,name] of players.entries()) state.updateScore(roundId(seed),'g',name,h,cardScores(seed,i)[h-1]);
  }
}
// With two players a skin contributes half the stake to the winner's net.
// Stroke play pays one stake to the outright low total. A tied finish pays zero.
function oracle(seed) {
  const [a,b] = players.map((_,i)=>cardScores(seed,i));
  const totals = [a,b].map(x=>x.reduce((sum,n)=>sum+n,0));
  let carry=0, netSkins=0;
  for (let i=0; i<9; i++) {
    carry++;
    if (a[i] !== b[i]) {
      netSkins += Math.sign(b[i]-a[i])*carry;
      carry=0;
    }
  }
  return {stroke_play:200*Math.sign(totals[1]-totals[0]), skins_carry:100*netSkins};
}
function checkMoney(round,seed,engine) {
  const expected=oracle(seed);
  for (const games of [['stroke_play'],['skins_carry'],round.games]) {
    const ledger=engine.calculateContestSettlement(round,games);
    assert.notEqual(ledger.pending,true);
    const net=games.reduce((sum,g)=>sum+expected[g],0);
    assert.deepEqual(Object.keys(ledger.netByPlayer).sort(), [...players].sort());
    assert.equal(Math.round(ledger.netByPlayer.Ari*100),net === 0 ? 0 : net);
    assert.equal(Math.round(ledger.netByPlayer.Jo*100),net === 0 ? 0 : -net);
    let transfers = 0;
    for (const t of ledger.transactions) {
      assert.ok(players.includes(t.from) && players.includes(t.to) && t.from !== t.to);
      const cents = Math.round(t.amount * 100);
      assert.ok(cents > 0 && Math.abs(t.amount * 100 - cents) < 1e-7);
      transfers += (t.to === 'Ari' ? 1 : -1) * cents;
    }
    assert.equal(transfers,net);
  }
}

async function phase(step,dir) {
  const {store,engine,saved,setActor} = boot(dir);
  await store.persist.rehydrate();
  const state=store.getState();
  const validationExamples=[];
  if (step==='tee') {
    assert.equal(state.contests.length,0);
    for (const seed of seeds) state.addContest(fixture(seed));
    mock.timers.setTime(minute(56));
    for (const seed of seeds) enter(state,seed,1,4);
    mock.timers.setTime(minute(65));
    for (const seed of seeds) await state.endRoundEarly(roundId(seed));
  } else if (step==='recover') {
    mock.timers.setTime(minute(160));
    for (const seed of seeds) {
      const id=roundId(seed), card=saved(id);
      assert.equal(card.endedAt,iso(65)); assertCells(card,seed,4);
      assert.equal(engine.hasUnsettledRoundInputs(card),true);
      assert.deepEqual(engine.calculateContestSettlement(card).transactions,[]);
      setActor('guest');
      await assert.rejects(state.resumeRound(id,card.endedAt),/organizer/);
      setActor('owner');
      assert.throws(()=>state.updateScore(id,'g','Ari',5,4),/locked/);
      await state.resumeRound(id,card.endedAt);
      assert.equal(saved(id).resumedAt,iso(160));
      assertCells(saved(id),seed,4);
      // Reject the entire patch even when its first cell is valid.
      const before=JSON.stringify(saved(id));
      const bad=[{playerId:'Ari',hole:5,strokes:3},{playerId:'Jo',hole:10,strokes:6}];
      assert.throws(()=>state.applyReviewedPartialImport(id,null,'g',bad),/outside/);
      for (const n of [NaN,-1,1.5,100]) assert.throws(()=>state.updateScore(id,'g','Ari',5,n),/Invalid score/);
      assert.equal(JSON.stringify(saved(id)),before);
    }
    mock.timers.setTime(minute(183));
    for (const seed of seeds) enter(state,seed,5,8);
  } else if (step==='finish') {
    mock.timers.setTime(minute(223));
    for (const seed of seeds) {
      const id=roundId(seed);
      assertCells(saved(id),seed,8);
      assert.equal(saved(id).resumedAt,iso(160));
      assert.throws(()=>state.completeContest(id),/Confirm every score/);
      enter(state,seed,9,9);
      setActor('guest');
      assert.throws(()=>state.completeContest(id),/organizer/);
      setActor('owner');
      state.completeContest(id);
      checkMoney(saved(id),seed,engine);
    }
  } else if (step==='verify') {
    mock.timers.setTime(minute(240));
    for (const seed of seeds) {
      const id=roundId(seed);
      assertCells(saved(id),seed,9);
      assert.equal(saved(id).status,'completed');
      await assert.rejects(state.resumeRound(id),/ended early/);
      assert.throws(()=>state.updateScore(id,'g','Ari',2,8),/locked/);
      checkMoney(saved(id),seed,engine);
    }
  } else if (step==='validation') {
    mock.timers.setTime(minute(240));
    // A fully played short course awards the win. The same front nine on a
    // scheduled 18-hole card genuinely needs a following hole to validate.
    for (const scheduled of [9,18]) {
      const c=fixture(1);
      c.gameConfig.validationRule=true;
      c.games=['skins_carry'];
      const firstNine=c.course.holes;
      if (scheduled===18) c.course.holes=firstNine.concat(firstNine.map(h=>({...h,num:h.num+9,hcp:h.hcp+9})));
      c.groups[0].players.forEach((p,i)=>{p.scores=cardScores(1,i).concat(Array(scheduled-9).fill(0));});
      const skins=engine.liveSkinsStatus(c,'g');
      assert.deepEqual(skins.skins.at(-1), {hole:9,winner:scheduled===9?'Ari':'Pending',value:scheduled===9?2:0});
      const ledger=engine.calculateContestSettlement(c);
      validationExamples.push({scheduled, played:9, lastSkin:skins.skins.at(-1), remaining:skins.remaining,
        ariNetCents:ledger.pending ? null : Math.round(ledger.netByPlayer.Ari*100)});
      if (scheduled===9) {
        assert.equal(skins.remaining,0);
        assert.equal(skins.totals.Ari,9);
        assert.equal(ledger.netByPlayer.Ari,9);
        assert.equal(engine.hasUnsettledRoundInputs(c),false);
      } else {
        assert.equal(skins.remaining,2);
        assert.equal(ledger.pending,true);
        assert.deepEqual(ledger.transactions,[]);
        c.groups[0].players.forEach((p,i) => p.scores.splice(9,9,...cardScores(1,i)));
        const finished = engine.liveSkinsStatus(c,'g');
        assert.deepEqual(finished.skins.at(-1),{hole:18,winner:'Ari',value:2});
        assert.equal(finished.totals.Ari,18);
        const complete=engine.calculateContestSettlement(c);
        assert.equal(complete.netByPlayer.Ari,18);
        validationExamples.push({scheduled, played:18, lastSkin:finished.skins.at(-1), remaining:finished.remaining,
          ariNetCents:Math.round(complete.netByPlayer.Ari*100)});
      }
    }
  }
  const observations = step==='validation' ? validationExamples : seeds.map(seed => {
    const card=saved(roundId(seed)), ledger=engine.calculateContestSettlement(card);
    return {seed, status:card.status, endedAt:card.endedAt, resumedAt:card.resumedAt,
      players:card.groups[0].players.map(p=>({name:p.name,played:p.scores.filter(n=>n>0).length,
        gross:p.scores.reduce((sum,n)=>sum+n,0),netCents:ledger.pending ? null : Math.round(ledger.netByPlayer[p.name]*100)})),
      settlementPending:ledger.pending===true,transfers:ledger.transactions.length};
  });
  fs.writeFileSync(path.join(dir,step+'.json'),JSON.stringify({phase:step,simulatedAt:new Date().toISOString(),observations}));
}

async function main() {
  assert.equal(process.env.RELEASE_ROUND_SIM,'1','Set RELEASE_ROUND_SIM=1 to run release-only verification');
  if (process.argv[2]==='--phase') {
    mock.timers.enable({apis:['Date'],now:tee});
    try { await phase(process.argv[3],process.argv[4]); } finally { mock.timers.reset(); }
    return;
  }
  assert.ok(path.isAbsolute(process.env.OUT_DIR || ''),'OUT_DIR must be absolute');
  fs.mkdirSync(process.env.OUT_DIR,{recursive:true});
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'qs-quick-nine-'));
  const report={clock:'simulated UTC', start:iso(0), finish:iso(240), seeds, cases:[], checkpoints:[]};
  try {
    for (const [step,minutes,caseIds] of [
      ['tee',65,[]],['recover',183,ids.slice(0,3)],['finish',223,[]],['verify',240,[ids[3]]],['validation',240,[ids[4]]],
    ]) {
      const result=spawnSync(process.execPath,[__filename,'--phase',step,dir],{encoding:'utf8'});
      if (result.error || result.status!==0) {
        const detail=result.error?.message || result.stderr;
        report.cases.push({id:caseIds[0] || ids[step==='tee'?0:3],status:'fail',phase:step,detail});
        throw Error(detail);
      }
      report.checkpoints.push(JSON.parse(fs.readFileSync(path.join(dir,step+'.json'),'utf8')));
      for (const id of caseIds) report.cases.push({id,status:'pass',verifiedAt:iso(minutes)});
      console.log('PASS',step,iso(minutes));
    }
  } finally {
    fs.writeFileSync(path.join(process.env.OUT_DIR,'cases.json'),JSON.stringify(report,null,2)+'\n');
    fs.rmSync(dir,{recursive:true,force:true});
  }
}
main().catch(e=>{ console.error(e); process.exitCode=1; });
