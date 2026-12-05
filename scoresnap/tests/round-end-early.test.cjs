const loadTs = require('./helpers/load-ts.cjs');

const auth = { user: { id: 'host' }, session: { user: { id: 'host' } }, isAnonymous: false };
let actor, bindings, events, endShared;
function harness() {
  actor = auth;
  bindings = [];
  events = {};
  endShared = jest.fn();
  const load = loadTs({
    '../config/auth': { REAL_AUTH_CONFIGURED: false },
    './auth-store': { useAuthStore: { getState: () => actor } },
    './guest-store': { useGuestStore: { getState: () => ({ bindings }) } },
    './online-store': { useOnlineStore: { getState: () => ({ events }) } },
    './scan-store': { useScanStore: { getState: () => ({ tier: 'td' }) } },
    '../services/tournament-sync': {},
    '../services/cross-device': { endOnlineOrdinaryRound: (...args) => endShared(...args) },
    'zustand/middleware': { persist: make => make, createJSONStorage: () => ({}) },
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
