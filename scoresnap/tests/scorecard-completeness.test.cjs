const load = require('./helpers/load-ts.cjs')();
const { scorecardCompleteness } = load('src/services/scorecard-completeness.ts');

const numbers = (n, from = 1) => Array.from({length:n}, (_, i) => i + from);
const course = holes => ({name:'My Course',holes:holes.map((num,i)=>({num,par:i===2?3:4,hcp:i+1,yards:150}))});
const person = (id, scores, extra={}) => ({id,name:id,handicap:0,scores,...extra});
const group = (players, extra={}) => ({id:'g',name:'Group 1',players,...extra});
const fixture = (players, extra={}) => ({id:'c',name:'Saturday Round',course:course(numbers(18)),status:'active',hasTeams:false,
  games:['stroke_play','skins'],betUnit:2,createdAt:'2026-12-01',groups:[group(players)],...extra});
const positions = list => list.map(h=>h.hole);

test('keeps named incomplete holes, blank intermediate slots and the untouched tail separate',()=>{
  const players=['Augie','Sam','Lee','Pat'].map((name,i)=>person(name,[4,i===3?0:3,0,4]));
  const before=fixture(players);
  const review=scorecardCompleteness(before);
  expect(review).toMatchObject({state:'partial',expectedScores:72,enteredScores:11,completeHoles:2,totalHoles:18,
    firstReviewHole:2,firstReviewIndex:2,sideGameInputs:'none',untouchedHoles:numbers(14,5)});
  expect(review.partialHoles).toEqual([{hole:2,index:2,missingCount:1,missingNames:['Pat'],expectedCount:4,enteredCount:3}]);
  expect(positions(review.gapHoles)).toEqual([3]);
  expect(positions(review.reviewHoles)).toEqual([2,3]);
  expect(scorecardCompleteness({...before,status:'completed',completionReason:'ended_early'})).toEqual(review);
  expect(before.groups[0].players[3].scores).toEqual([4,0,0,4]);
});

test('empty and untouched leading holes are neutral; an all-entered card has no review entries',()=>{
  const empty=scorecardCompleteness(fixture([person('A',[]),person('B',[0,NaN,-1,2.5,100])]));
  expect(empty).toMatchObject({state:'empty',enteredScores:0,expectedScores:36,reviewHoles:[],untouchedHoles:numbers(18),firstReviewIndex:null});
  const one=scorecardCompleteness(fixture([person('A',[0,0,4])],{course:course(numbers(9))}));
  expect(one.gapHoles).toEqual([]);
  expect(one.untouchedHoles).toEqual([1,2,4,5,6,7,8,9]);
  const full=scorecardCompleteness(fixture([person('A',Array(18).fill(4)),person('B',Array(18).fill(3))],{course:course(numbers(9,10))}));
  expect(full).toMatchObject({state:'complete',enteredScores:18,expectedScores:18,completeHoles:9,reviewHoles:[],untouchedHoles:[]});
});

test('nine-hole shotgun wraps the physical labels while retaining the route indexes; ambiguous start does not assert a gap',()=>{
  const g=group([person('A',[0,4,0,0,0,0,0,3,0]),person('B',[0,0,0,0,0,0,0,3,0])],{startSlot:{hole:16}});
  const c=fixture([],{course:course(numbers(9,10)),startType:'shotgun',groups:[g]});
  const result=scorecardCompleteness(c);
  expect(positions(result.reviewHoles)).toEqual([18,10,11]);
  expect(result.firstReviewIndex).toBe(9);
  expect(result.partialHoles[0]).toMatchObject({hole:11,index:2,missingNames:['B']});
  expect(result.untouchedHoles).toEqual([16,12,13,14,15]);
  expect(scorecardCompleteness({...c,groups:[{...g,startSlot:undefined}]}).gapHoles).toEqual([]);
});

test('distinct groups never imply another group played intervening holes; repeated player IDs count one scoring unit',()=>{
  const c=fixture([],{course:course(numbers(5)),groups:[
    group([person('A',[3,0,0,0,0])]),group([person('A',[3,0,0,0,0]),person('B',[0,0,0,0,5])],{id:'g2',startSlot:{hole:5}})]});
  const result=scorecardCompleteness(c);
  expect(result).toMatchObject({enteredScores:2,expectedScores:10});
  // g2's known starting sequence is 5,1,2,3,4, so 2–4 aren't between its observed positions.
  expect(result.gapHoles).toEqual([]);
  expect(result.partialHoles.map(h=>h.missingNames)).toEqual([['B'],['A']]);
  const sameName=scorecardCompleteness(fixture([person('p1',[4],{name:'Alex'}),person('p2',[],{name:'Alex'})]));
  expect(sameName.partialHoles[0]).toMatchObject({expectedCount:2,enteredCount:1,missingCount:1,missingNames:['Alex (Group 1, row 2)']});
});

test('versioned shared-ball formats count a team card once per group; legacy team modes still read the golfers',()=>{
  const players=['A','B','C','D'].map((name,i)=>person(name,Array(9).fill(4),{team:i<2?'Red':'Blue'}));
  for(const game of ['alternate_shot','chapman']){
    const c=fixture(players,{course:course(numbers(9,10)),games:[game],gameConfig:{rulesVersion:1},
      auxiliaryByScope:{'default/g':{teamCards:{1:{Red:3},2:{Blue:4,Red:3}}}}});
    const result=scorecardCompleteness(c);
    expect(result).toMatchObject({state:'partial',enteredScores:3,expectedScores:18,completeHoles:1,sideGameInputs:'none'});
    expect(result.partialHoles[0]).toMatchObject({hole:10,index:1,missingNames:['Team Blue']});
    expect(scorecardCompleteness({...c,gameConfig:undefined})).toMatchObject({state:'complete',enteredScores:36,expectedScores:36});
    expect(scorecardCompleteness({...c,games:[game,'skins']})).toMatchObject({state:'unknown',partialHoles:[],sideGameInputs:'unknown'});
    const multi={...c, groups:[group(players),group(players.map(p=>({...p,id:p.id+'2'})),{id:'g2'})]};
    expect(scorecardCompleteness(multi)).toMatchObject({expectedScores:36,enteredScores:3});
  }
});

test('confirms only the selected active round, distinguishes missing strokes from missing side-game facts, and accepts an explicit no-event',()=>{
  const holes=course(numbers(3)); const players=[person('A',[4,3,4]),person('B',[4,3,4])];
  const current={id:'r2',number:2,name:'Day 2',course:holes,groups:[group(players)]};
  const c=fixture([],{games:['stroke_play','snake'],isTournament:true,currentRound:2,
    gameConfig:{rulesVersion:1},rounds:[{...current,id:'r1',number:1,groups:[group([person('X',[])])]},current],
    auxiliaryByScope:{'r1/g':{snake:{1:[],2:[],3:[]}},'r2/g':{snake:{1:[],2:[]}}}});
  expect(scorecardCompleteness(c)).toMatchObject({state:'complete',expectedScores:6,completeHoles:3,sideGameInputs:'pending'});
  c.auxiliaryByScope['r2/g'].snake[3]=[];
  expect(scorecardCompleteness(c).sideGameInputs).toBe('ready');
  players[1].scores[2]=0;
  expect(scorecardCompleteness(c)).toMatchObject({state:'partial',sideGameInputs:'unknown'});
  delete c.auxiliaryByScope['r2/g'].snake[2];
  expect(scorecardCompleteness(c)).toMatchObject({state:'partial',sideGameInputs:'pending'});
  expect(scorecardCompleteness({...c,currentRound:3}).state).toBe('unknown');
});

test('legacy event aliases, explicit no-greenie, and inapplicable or unconfirmed variant inputs remain distinct',()=>{
  const players=[person('A',[4,4,3]),person('B',[5,4,4])];
  const base=fixture(players,{course:course(numbers(3)),games:['greenies'],auxiliaryData:{greenies:{3:null}}});
  expect(scorecardCompleteness(base).sideGameInputs).toBe('ready');
  expect(scorecardCompleteness({...base,games:['bingo_bango_bongo'],auxiliaryData:{bingo_bango_bongo:
    Object.fromEntries(numbers(3).map(i=>[i,{bingo:null,bango:null,bongo:null}]))}}).sideGameInputs).toBe('ready');
  const stable={...base,games:['stableford'],gameConfig:{rulesVersion:1,inputRulesVersion:1,jokerEnabled:true}};
  expect(scorecardCompleteness(stable).sideGameInputs).toBe('pending');
  expect(scorecardCompleteness({...stable,auxiliaryData:{jokerDeclarations:{0:{A:[1,2],B:[1,3]}}}}).sideGameInputs).toBe('ready');
  expect(scorecardCompleteness({...stable,games:['stroke_play']}).sideGameInputs).toBe('none');
});

test('missing, duplicated, or invalid physical holes and an absent unit identity never fabricate a card',()=>{
  for(const c of [undefined,{holes:[null]},course([]),course([1,1,2]),course([0,1]),course([19])]){
    expect(scorecardCompleteness(fixture([person('A',[3])],{course:c}))).toMatchObject({state:'unknown',firstReviewHole:null,expectedScores:0});
  }
  expect(scorecardCompleteness(fixture([])).state).toBe('unknown');
  expect(scorecardCompleteness(fixture([person('',[3])])).state).toBe('unknown');
  const unnamed=scorecardCompleteness(fixture([person('a',[4]),person('historical-id',[],{name:''})]));
  expect(unnamed.partialHoles[0]).toMatchObject({missingCount:1,missingNames:[]});
});
