const loadTs = require('./helpers/load-ts.cjs');

const auth = { user: { id: 'host' }, session: { user: { id: 'host' } }, isAnonymous: false };
let actor, bindings, events, endShared, resumeShared;
function harness(onPersist) {
  actor = auth;
  bindings = [];
  events = {};
  endShared = jest.fn();
  resumeShared = jest.fn();
  const load = loadTs({
    '../config/auth': { REAL_AUTH_CONFIGURED: false },
    './auth-store': { useAuthStore: { getState: () => actor } },
    './guest-store': { useGuestStore: { getState: () => ({ bindings }) } },
    './online-store': { useOnlineStore: { getState: () => ({ events }) } },
    './scan-store': { useScanStore: { getState: () => ({ tier: 'td' }) } },
    '../services/tournament-sync': {},
    '../services/cross-device': { endOnlineOrdinaryRound: (...args) => endShared(...args), resumeOnlineOrdinaryRound: (...args) => resumeShared(...args) },
    'zustand/middleware': { persist: make => (set,get,api) => make(patch => {
      const result=set(patch);
      return onPersist ? onPersist(get()) : result;
    }, get, api), createJSONStorage: () => ({}) },
    '@react-native-async-storage/async-storage': {},
  });
  const { useContestStore } = load('src/stores/contest-store.ts');
  return { store: useContestStore, ...load('src/services/round-lifecycle.ts'), ...load('src/engine/contest-results.ts') };
}
const card = (scores = [0, 0], extra = {}) => ({
  id: 'c', name: 'Round', course: { name: 'Course', holes: [1, 2].map(num => ({ num, par: 4, hcp: num })) },
  games: ['stroke_play'], betUnit: 1, hasTeams: false, createdAt: '2026-01-01', status: 'active',
  groups: [{ id: 'g', name: 'Group', players: ['A', 'B'].map(id => ({ id, name: id, handicap: 0, scores: [...scores] })) }],
  ...extra,
});

test.each([[0, 0], [5, 0], [5, 4]])('local creator closes any score state, retaining entered values and blanks %p %p', async (a, b) => {
  const { store, calculateContestSettlement, earlyEndHasUnsettledResults } = harness();
  store.getState().addContest(card([a,b]));
  await store.getState().endRoundEarly('c');
  const ended = store.getState().contests[0];
  expect(ended).toMatchObject({ status:'completed', completionReason:'ended_early', creatorId:'host', eventKind:'ordinary' });
  expect(Date.parse(ended.endedAt)).toBeGreaterThan(0);
  expect(ended.groups[0].players[0].scores).toEqual([a,b]);
  expect(earlyEndHasUnsettledResults(ended)).toBe(!a || !b);
  if (!a || !b) expect(calculateContestSettlement(ended)).toMatchObject({ pending:true, transactions:[] });
  expect(() => store.getState().updateScore('c','g','A',1,3)).toThrow('locked');
  expect(() => store.getState().updateContest('c',{status:'active'})).toThrow();
  expect(() => store.getState().completeContest('c')).toThrow('already ended');
});

test('shared owner proof, tournament classification, and guest/spectator state are enforced beneath the UI', async () => {
  const { store, mayEndRoundEarly } = harness();
  store.getState().addContest(card([4,4]));
  const saved = store.getState().contests[0];
  const owner = { actorId:'host', anonymous:false };
  expect(mayEndRoundEarly({...saved, hasTeams:true}, owner)).toBe(true);
  for (const c of [{eventKind:undefined}, {eventKind:'tournament'}, {isTournament:true}, {rounds:[{groups:saved.groups},{groups:saved.groups}]}, {groups:[...saved.groups,...saved.groups]}]) {
    store.setState({contests:[{...saved,...c}]});
    await expect(store.getState().endRoundEarly('c')).rejects.toThrow('ordinary');
  }
  store.setState({contests:[saved]});
  actor = { ...auth, session:{user:{id:'different'}} };
  await expect(store.getState().endRoundEarly('c')).rejects.toThrow('organizer');
  actor = auth;
  for (const role of ['viewer','player','scorer']) {
    events.c = {membership:{role,status:'approved'}};
    await expect(store.getState().endRoundEarly('c')).rejects.toThrow('organizer');
  }
  events = {}; bindings = [{contestId:'c'}];
  await expect(store.getState().endRoundEarly('c')).rejects.toThrow('organizer');
  expect(store.getState().contests[0].status).toBe('active');
});

test('shared end waits for server, rejects late mutations, and retries without dropping unconfirmed data', async () => {
  const {store} = harness();
  store.getState().addContest(card([5,0]));
  const saved = {...store.getState().contests[0], onlineSharingAttempted:true};
  store.setState({contests:[saved]});
  endShared.mockRejectedValueOnce(new Error('offline'));
  await expect(store.getState().endRoundEarly('c')).rejects.toThrow('offline');
  expect(store.getState().contests[0]).toEqual(saved);
  let resolve;
  endShared.mockImplementation(() => new Promise(done => { resolve = done; }));
  const ending = store.getState().endRoundEarly('c');
  expect(() => store.getState().updateScore('c','g','A',2,3)).toThrow('being ended');
  await expect(store.getState().endRoundEarly('c')).rejects.toThrow('being ended');
  resolve({contest:saved, endedAt:'2026-02-01T00:00:00Z'});
  await ending;
  expect(store.getState().contests[0].endedAt).toBe('2026-02-01T00:00:00Z');
});

test('an unconfirmed side game with full strokes withholds the whole payout, even for a selected side ledger', () => {
  const {calculateContestSettlement} = harness();
  const c = card([4,4], { completionReason:'ended_early', status:'completed', games:['stroke_play','snake'], gameConfig:{rulesVersion:1} });
  expect(calculateContestSettlement(c,['stroke_play'])).toMatchObject({pending:true, transactions:[]});
});

test('fresh owner restore keeps the terminal reason and an old active snapshot cannot unlock or rewrite it', () => {
  const load = loadTs();
  const {overlayScorecard} = load('src/services/scorecard-overlay.ts');
  const {restoreOwnerContest} = load('src/services/restore-owner-contest.ts');
  const c = card([5,4]);
  const remote = { contest_id:'c', name:'Round', protocol:1, revision:5, completed:true, games:['stroke_play'], id_map:[],
    course:c.course, capabilities:{event_kind:'ordinary',ended_early_at:'2026-02-01T00:00:00Z'}, rounds:[
      {id:'c',number:1,name:'Round',course:c.course,groups:[{id:'g',name:'Group'}],
       players:c.groups[0].players.map(p=>({id:p.id, displayName:p.name, group_id:'g', cells:[{hole:1,strokes:3,version:1}]}))}] };
  const ended = overlayScorecard({...c,onlineEdits:{'["c","A",1]':{strokes:8,token:'pending'}}}, remote);
  expect(ended.groups[0].players[0].scores).toEqual([3,0]);
  expect(restoreOwnerContest(remote)).toMatchObject({eventKind:'ordinary', completionReason:'ended_early', status:'completed'});
  expect(overlayScorecard(ended,{...remote,completed:false,capabilities:{}})).toBe(ended);
});

test('older enrollment retries only the missing canonical kind column; authority errors propagate', async () => {
  const { insertHostRound } = loadTs()('src/services/online-enrollment.ts');
  const row = { event_kind:'tournament', is_tournament:true, owner_id:'owner' };
  const missing = { code:'PGRST204', message:'Could not find the event_kind column' };
  const insert = jest.fn().mockResolvedValueOnce({error:missing}).mockResolvedValueOnce({error:null});
  await insertHostRound(row, insert);
  expect(insert.mock.calls.map(args => args[0])).toEqual([row, {is_tournament:true,owner_id:'owner'}]);
  const forbidden = { code:'42501', message:'event_kind is protected' };
  const denied = jest.fn().mockResolvedValue({error:forbidden});
  await expect(insertHostRound(row,denied)).rejects.toEqual(forbidden);
  expect(denied).toHaveBeenCalledTimes(1);
});

test('an acknowledged watch retry uses the frozen first card, preserves blanks and withholds uncertified payouts', () => {
  const { applySealedWatchCard, buildSnapshot } = loadTs()('src/services/live-share-snapshot.ts');
  const c = card([5,4]);
  const frozen = buildSnapshot({...c, completionReason:'ended_early', status:'completed'});
  frozen.players[0].scores = [5,0]; frozen.settlementPending = true;
  const ended = applySealedWatchCard(c,frozen);
  expect(ended.groups[0].players[0].scores).toEqual([5,0]);
  expect(ended.earlySettlementPending).toBe(true);
  expect(c.groups[0].players[0].scores).toEqual([5,4]);
});

test('creator resumes the same local card after reload, scores again, and a stale confirmation cannot resume the next end', async () => {
  const { store, mayResumeRound, calculateContestSettlement } = harness();
  const current = () => store.getState().contests[0];
  store.getState().addContest(card([5,0]));
  const liveBeforeEnd = calculateContestSettlement(current());
  await store.getState().endRoundEarly('c');
  const end = current().endedAt;
  store.setState({contests:JSON.parse(JSON.stringify([current()]))});
  expect(mayResumeRound(current(),{actorId:'host',anonymous:false})).toBe(true);
  await store.getState().resumeRound('c',end);
  const started = current();
  expect(started).toMatchObject({status:'active',lastEarlyEndAt:end});
  expect(started.completionReason).toBeUndefined();
  expect(started.endedAt).toBeUndefined();
  expect(started.groups[0].players[0].scores).toEqual([5,0]);
  expect(calculateContestSettlement(started)).toEqual(liveBeforeEnd);
  await store.getState().resumeRound('c',end);
  expect(current()).toBe(started);
  store.getState().updateScore('c','g','A',2,4);
  await store.getState().endRoundEarly('c');
  expect(Date.parse(current().endedAt)).toBeGreaterThan(Date.parse(started.resumedAt));
  await expect(store.getState().resumeRound('c',end)).rejects.toThrow('changed');
  expect(current().groups[0].players[0].scores).toEqual([5,4]);
});

test('resume denies formal finals, tournaments of every shape, other accounts, guests and known non-host memberships', async () => {
  const { store } = harness();
  store.getState().addContest(card());
  await store.getState().endRoundEarly('c');
  const ended = store.getState().contests[0];
  for (const patch of [{completionReason:undefined}, {eventKind:undefined}, {eventKind:'tournament'}, {isTournament:true},
    {groups:[...ended.groups,...ended.groups]}, {rounds:[{groups:ended.groups},{groups:ended.groups}]}, {endedAt:undefined}]) {
    store.setState({contests:[{...ended,...patch}]});
    await expect(store.getState().resumeRound('c')).rejects.toThrow('organizer');
  }
  store.setState({contests:[ended]});
  for (const role of ['viewer','player','scorer']) {
    events.c = { membership:{role,status:'approved'} };
    await expect(store.getState().resumeRound('c')).rejects.toThrow('organizer');
  }
  events = {}; actor = {...auth,session:{user:{id:'another'}}};
  await expect(store.getState().resumeRound('c')).rejects.toThrow('organizer');
  actor = auth; bindings = [{contestId:'c'}];
  await expect(store.getState().resumeRound('c')).rejects.toThrow('organizer');
  expect(resumeShared).not.toHaveBeenCalled();
});

test('shared resume waits for acknowledgment, fails closed, preserves timestamp precision and retries once', async () => {
  const {store} = harness();
  store.getState().addContest(card([4,0]));
  const endedAt = '2026-12-06T02:03:04.123456+00:00', resumedAt = '2026-12-06T02:03:04.654321+00:00';
  const ended = {...store.getState().contests[0], status:'completed',completionReason:'ended_early',endedAt,onlineSharingAttempted:true};
  store.setState({contests:[ended]});
  resumeShared.mockRejectedValueOnce(Error('offline'));
  await expect(store.getState().resumeRound('c',endedAt)).rejects.toThrow('offline');
  expect(store.getState().contests[0]).toBe(ended);
  let resolve;
  resumeShared.mockImplementation(() => new Promise(done => {resolve=done;}));
  const resuming = store.getState().resumeRound('c',endedAt);
  expect(() => store.getState().updateScore('c','g','A',2,3)).toThrow('Wait');
  await expect(store.getState().resumeRound('c',endedAt)).rejects.toThrow('Wait');
  resolve({contest:ended,resumedAt});
  await resuming;
  await store.getState().resumeRound('c',endedAt);
  expect(store.getState().contests[0]).toMatchObject({status:'active',lastEarlyEndAt:endedAt,resumedAt});
  expect(resumeShared).toHaveBeenCalledTimes(2);
});

test('only a newer receipt allows reopening, resumed owner restores active, stale snapshots cannot refreeze or reopen later finals', () => {
  const load = loadTs();
  const {overlayScorecard} = load('src/services/scorecard-overlay.ts');
  const {restoreOwnerContest} = load('src/services/restore-owner-contest.ts');
  const c = card([4,0]);
  const endedAt='2026-06-01T05:05:06.000001+00:00', resumedAt='2026-06-01T05:05:06.000002+00:00';
  const old = {contest_id:'c',protocol:1,revision:10,completed:true,capabilities:{ended_early_at:endedAt,event_kind:'ordinary'},
    id_map:[],course:c.course,games:c.games,rounds:[{id:'c',number:1,name:'Round',course:c.course,
      players:c.groups[0].players.map(p=>({id:p.id,displayName:p.name,group_id:'g',cells:[{hole:1,version:2,strokes:4}]})),
      groups:[{id:'g',name:'Group'}]}]};
  const ended=overlayScorecard(c,old);
  expect(overlayScorecard(ended,{...old,revision:11,completed:false,capabilities:{}})).toBe(ended);
  const open={...old,revision:12,completed:false,capabilities:{resumed_at:resumedAt,last_early_end_at:endedAt,event_kind:'ordinary'}};
  const resumed=overlayScorecard({...ended,onlineEdits:{'["c","A",1]':{token:'old-unaccepted-draft',strokes:8}}},open);
  expect(resumed.groups[0].players[0].scores[0]).toBe(4);
  const freshDraft={...resumed,onlineEdits:{'["c","A",1]':{token:'fresh',strokes:6,resumedAt}}};
  expect(overlayScorecard(freshDraft,open).groups[0].players[0].scores[0]).toBe(6);
  expect(resumed).toMatchObject({status:'active',resumedAt,remoteLifecycleRevision:12,lastEarlyEndAt:endedAt});
  expect(restoreOwnerContest(open)).toMatchObject({status:'active',resumedAt,remoteLifecycleRevision:12});
  expect(overlayScorecard(resumed,old)).toBe(resumed);
  const late=overlayScorecard(resumed,{...old,revision:13,capabilities:{...open.capabilities,ended_early_at:'2026-06-02T10:00:00.000001Z'}});
  expect(late.status).toBe('completed');
  expect(overlayScorecard(late,open)).toBe(late);
  const final=overlayScorecard(resumed,{...open,completed:true,revision:14});
  expect(final.status).toBe('completed');
  expect(final.completionReason).toBeUndefined();
  expect(overlayScorecard(final,open)).toBe(final);
});

test('published rounds only end on a reversible backend; new publications carry the resume generation, and watch retries restore exact saved scores', async () => {
  const rpc=jest.fn(), getSession=async()=>({data:{session:{user:{id:'host'}}}});
  const load=loadTs({'../config/auth':{REAL_AUTH_CONFIGURED:true},'../db/supabase':{supabase:{rpc,auth:{getSession}}},
    '../stores/auth-store':{useAuthStore:{getState:()=>auth}}});
  const {endWatchRound,resumeWatchRound}=load('src/services/live-share.ts');
  const {buildSnapshot}=load('src/services/live-share-snapshot.ts');
  const c=card([4,0],{eventKind:'ordinary',watchSharingAttempted:true});
  rpc.mockResolvedValueOnce({data:null,error:{code:'PGRST202'}});
  await expect(endWatchRound(c,'host')).rejects.toThrow('resume update');
  expect(rpc.mock.calls.map(call=>call[0])).toEqual(['end_resumable_published_round']);
  const endedAt='2026-12-03T10:00:00.123456+00:00', resumedAt='2026-12-03T10:02:00.654321+00:00';
  const closed={...c,status:'completed',completionReason:'ended_early',endedAt};
  const saved=buildSnapshot(c); saved.players[0].scores=[3,0];
  rpc.mockResolvedValueOnce({data:{status:'active',previous_ended_at:endedAt,resumed_at:resumedAt,snapshot:saved}});
  const receipt=await resumeWatchRound(closed,'host');
  expect(receipt.contest.groups[0].players[0].scores).toEqual([3,0]);
  expect(rpc.mock.calls[1]).toEqual(['resume_published_round',{p_local_id:'c',p_expected_ended_at:endedAt}]);
  expect(buildSnapshot({...c,resumedAt:receipt.resumedAt,watchResumeGeneration:receipt.resumedAt})).toMatchObject({resumedAt,completed:false});
  expect(buildSnapshot({...c,resumedAt:receipt.resumedAt}).resumedAt).toBeUndefined();
});

test('cross-device adapters reject an older backend, validate the exact ended episode, refresh actual cell versions and recover an acknowledged resume without a second RPC', async () => {
  const rpc=jest.fn(), rejoinHost=jest.fn(), repair=jest.fn();
  const load=loadTs({'react-native':{Platform:{OS:'ios'}},'expo-crypto':{}, '../config/auth':{REAL_AUTH_CONFIGURED:true},
    '../config/features':{CROSS_DEVICE_SHARING_ENABLED:true}, '../db/outbox-storage':{},
    './score-outbox':{scoreOutbox:()=>({inspect:async()=>({entries:[]})})},
    '../db/supabase':{supabase:{rpc,auth:{getSession:async()=>({data:{session:{user:{id:'host'}}}})}}},
    './online-client':{onlineClient:()=>({rejoinHost}),foregroundRetry:()=>jest.fn()},
    '../stores/online-store':{useOnlineStore:{getState:()=>({events:{},repair})}}});
  const {endOnlineOrdinaryRound,resumeOnlineOrdinaryRound}=load('src/services/cross-device.ts');
  const c=card([4,0],{eventKind:'ordinary'});
  const tap='2026-05-01T10:00:00.123456+00:00', restart='2026-05-01T10:03:01.002345+00:00';
  const base={contest_id:'c',protocol:1,revision:1,completed:false,id_map:[],capabilities:{event_kind:'ordinary',enabled:true},
    rounds:[{id:'c',number:1,players:c.groups[0].players.map(p=>({id:p.id,cells:[{hole:1,version:1,strokes:4},{hole:2,version:0,strokes:null}]}))}]};
  rejoinHost.mockResolvedValueOnce({snapshot:base});
  await expect(endOnlineOrdinaryRound(c,'host')).rejects.toThrow('resume update');
  expect(rpc).not.toHaveBeenCalled();
  const closed={...base,revision:5,completed:true,capabilities:{...base.capabilities,ended_early_at:tap,enabled:false}};
  const saved={...c, status:'completed', completionReason:'ended_early', endedAt:tap, remoteLifecycleRevision:5};
  rejoinHost.mockResolvedValueOnce({snapshot:closed});
  await expect(resumeOnlineOrdinaryRound({...saved,endedAt:'different'},'host')).rejects.toThrow('status');
  expect(rpc).not.toHaveBeenCalled();
  const open={...base,revision:8,capabilities:{...base.capabilities,can_resume_early_end:true,ended_early_at:null,resumed_at:restart,last_early_end_at:tap},
    rounds:[{...base.rounds[0],players:base.rounds[0].players.map(p=>({...p,cells:[{hole:1,version:8,strokes:4},{hole:2,version:8,strokes:null}]}))}]};
  rejoinHost.mockResolvedValueOnce({snapshot:closed}).mockResolvedValueOnce({snapshot:open});
  rpc.mockResolvedValueOnce({data:{status:'active',previous_ended_at:tap,resumed_at:restart,revision:8}});
  const result=await resumeOnlineOrdinaryRound(saved,'host');
  expect(result.contest).toMatchObject({status:'active',resumedAt:restart,remoteLifecycleRevision:8});
  expect(rpc).toHaveBeenCalledWith('resume_casual_round',{contest_id:'c',expected_ended_at:tap,expected_revision:5});
  rejoinHost.mockResolvedValueOnce({snapshot:open});
  expect((await resumeOnlineOrdinaryRound(saved,'host')).resumedAt).toBe(restart);
  expect(rpc).toHaveBeenCalledTimes(1);
  rejoinHost.mockResolvedValueOnce({snapshot:open});
  await expect(endOnlineOrdinaryRound(c,'host')).rejects.toThrow('resumed elsewhere');
});


test.each([false,true])('failed local resume persistence leaves a retryable closure while preserving any newer host overlay (%p)', async freshOverlay => {
  let fail, markWriting, inject = false;
  const writing = new Promise(done => {markWriting=done;});
  const {store} = harness(state=>{
    const saved=state.contests[0];
    if (inject && saved?.status === 'active' && saved.resumedAt) {
      inject=false;
      markWriting();
      return new Promise((resolve,reject)=>{fail=reject;});
    }
  });
  const current=()=>store.getState().contests[0];
  store.getState().addContest(card([5,0]));
  await store.getState().endRoundEarly('c');
  const closed=current(), token=closed.endedAt;
  inject=true;
  const request=store.getState().resumeRound('c',token);
  await writing;
  let newer;
  if (freshOverlay) {
    newer={...current(),remoteLifecycleRevision:20,groups:card([5,3]).groups};
    store.setState({contests:[newer]});
  }
  fail(Error('disk is full'));
  await expect(request).rejects.toThrow('disk is full');
  if (freshOverlay) {
    expect(current()).toBe(newer);
    expect(current().groups[0].players[0].scores).toEqual([5,3]);
  } else {
    expect(current()).toBe(closed);
    await store.getState().resumeRound('c',token);
    expect(current()).toMatchObject({status:'active',lastEarlyEndAt:token});
  }
});
