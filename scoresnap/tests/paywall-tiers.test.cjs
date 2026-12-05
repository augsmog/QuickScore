const fs=require('fs'),ts=require('typescript');
const read=p=>fs.readFileSync(p,'utf8');
function load(p,deps={}) {const m={exports:{}};new Function('require','module','exports',ts.transpileModule(read(p),{compilerOptions:{module:ts.ModuleKind.CommonJS,esModuleInterop:true,jsx:ts.JsxEmit.ReactJSX}}).outputText)(id=>{if(id==='@/services/platform-alert')return {showAlert:(...args)=>deps['react-native']?.Alert?.alert?.(...args)};if(id.endsWith('/ui/SafeScreen'))return {SafeScreen:'SafeAreaView',SheetSurface:'View',FullScreenSheet:'Modal'};if(id in deps)return deps[id];if(id.endsWith('/ui/contest-back'))return load('src/ui/contest-back.ts');throw Error(id)},m,m.exports);return m.exports;}
// AUG-817: this suite encodes the Pro-enabled product contract (free is gated, 3-scan cap, hosting
// shape gates). Pin the reversible pro_enabled flag ON (setProEnabled) on every freshly-loaded
// entitlements module so it keeps passing when the shipped default is OFF; the flag-off direction
// lives in tests/pro-enabled-flag.test.cjs. The same instance is passed to the scan-store below.
const entitlement=()=>{const e=load('src/services/entitlements.ts');e.setProEnabled(true);e.setTdEnabled(true);return e;};
test('1 TD implies Pro, active entitlements only',()=>{const e=entitlement();expect(e.tierFromCustomerInfo({entitlements:{active:{'SnapScore TD':{}}}})).toBe('td');expect(e.tierFromCustomerInfo({entitlements:{active:{'SnapScore Pro':{}}}})).toBe('pro');expect(e.tierFromCustomerInfo({entitlements:{active:{}}})).toBe('free');});
test('2 exactly four free games; premium addition gates preserve saved scores',()=>{const e=entitlement();expect(e.FREE_GAMES).toEqual(['stroke_play','match_play','stableford','best_ball']);for(const id of e.FREE_GAMES)expect(e.canUseGame(id,'free')).toBe(true);expect(e.canUseGame('skins','free')).toBe(false);expect(e.canUseGame('skins','pro')).toBe(true);for(const p of ['app/contest/[id]/edit.tsx','app/(tabs)/index.tsx'])expect(read(p)).toContain('canUseGame');expect(read('app/contest/[id]/games.tsx')).toContain('Add a game');});
test('3 settlement and stats gated',()=>{const e=entitlement();expect(e.canSeeSettlement('free')).toBe(false);expect(e.canSeeStats('td')).toBe(true);expect(read('app/statistics.tsx')).toContain('PaywallTeaser');expect(read('app/contest/[id]/settlement.tsx')).toMatch(/canSeeSettlement\(tier\)\)\s*return <SettlementScreenContent \/>/);});
test('4 hosting shape gates only hosts',()=>{const e=entitlement();for(const tier of ['free','pro','td']){expect(e.canHostTournament({groups:[{}],rounds:[{}]},tier)).toBe(true);expect(e.canHostTournament({groups:[{},{}]},tier)).toBe(tier==='td');expect(e.canHostTournament({rounds:[{},{}]},tier)).toBe(tier==='td');}expect(read('app/contest/[id]/tournament-rounds.tsx')).toContain('canHostTournament');});
test('5 sharing remains free',()=>{expect(read('app/paywall.tsx')).not.toContain('Share & export results');for(const p of ['app/join/[code].tsx','app/r/[token].tsx'])expect(read(p)).not.toMatch(/canHostTournament|isPro|paywall/);});
test('6 monthly scans reset at local month boundary; paid unlimited',()=>{const e=entitlement();expect(e.scanAllowance('free',new Date(2026,9,31))).toEqual({limit:3,monthKey:'2026-10'});expect(e.scanAllowance('td',new Date()).limit).toBe(Infinity);const s=load('src/stores/scan-store.ts',{'../services/entitlements':e,'./persisted-keys':load('src/stores/persisted-keys.ts'),zustand:require('zustand'),'zustand/middleware':{persist:f=>f,createJSONStorage:()=>({})},'@react-native-async-storage/async-storage':{}}).useScanStore;s.setState({scanMonth:'2026-09',scansUsed:99});expect(s.getState().getRemainingFreeScans()).toBe(3);for(let i=0;i<3;i++)expect(s.getState().useScan()).toBe(true);expect(s.getState().useScan()).toBe(false);});
test('7 cloud OCR rejects before file or network without explicit consent',async()=>{let consent=null;const invoke=jest.fn(),file=jest.fn();const cloud=load('src/services/claude-ocr.ts',{'../stores/settings-store':{useSettingsStore:{getState:()=>({ocrConsent:consent})}},'../stores/scan-store':{useScanStore:{getState:()=>({useScan:()=>true})}},'expo-file-system/legacy':{readAsStringAsync:file},'../db/supabase':{supabase:{functions:{invoke}}},'./ocr-review':{}});for(const choice of [null,false]){consent=choice;await expect(cloud.recognizeWithClaude('x')).rejects.toThrow(/consent/i);}expect(file).not.toHaveBeenCalled();expect(invoke).not.toHaveBeenCalled();expect(read('app/settings.tsx')).toContain('ocrConsent');expect(read('app/scan/index.tsx')).toContain('requestOCRConsent');});
test('8 two plans, four packages, eligibility and legal disclosures',()=>{const s=read('app/paywall.tsx')+read('src/services/paywall-plans.ts')+read('src/ui/paywall-copy.ts');for(const text of ['24.99','3.99','79.99','12.99','td_annual','td_monthly','checkTrialOrIntroductoryPriceEligibility','Apple Account','24 hours','Account Settings','PRIVACY_URL','TERMS_URL'])expect(s).toContain(text);expect(s).not.toMatch(/lifetime/i);});
test('9 product setup documented in service',()=>{const s=read('src/services/purchases.ts');for(const id of ['snapscore.pro.annual','snapscore.pro.monthly','snapscore.td.annual','snapscore.td.monthly','TD level 1','Pro level 2'])expect(s).toContain(id);});
const persistence={persist:f=>f,createJSONStorage:()=>({})};
function contestStore(){return load('src/stores/contest-store.ts',{'./persisted-keys':load('src/stores/persisted-keys.ts'),'./online-store':{useOnlineStore:{getState:()=>({events:{}})}},
 '../services/ocr-review':load('src/services/ocr-review.ts'),'../config/auth':{REAL_AUTH_CONFIGURED:false},'./auth-store':{useAuthStore:{getState:()=>({})}},'../services/guest-join':{generateJoinCode:()=> 'ABC234'},zustand:require('zustand'),'zustand/middleware':persistence,'@react-native-async-storage/async-storage':{},'../services/tournament-sync':{syncScore:async()=>{}},
}).useContestStore;}
const fixture=()=>{const groups=[0,1].map(i=>({id:'g'+i,name:'Group '+i,players:[{id:'p'+i,name:'Guest '+i,handicap:0,scores:Array(18).fill(0)}]}));return {id:'c',name:'Tournament',status:'active',joinCode:'ABC234',course:{holes:Array.from({length:18},(_,i)=>({num:i+1,par:4,hcp:i+1}))},groups,games:['skins'],rounds:[1,2].map(n=>({id:'r'+n,number:n,groups})),isTournament:true,currentRound:2};};
test('free guest joins and scores multi-group multi-round tournament through actual services/store',async()=>{
 const e=entitlement(),c=fixture(),store=contestStore();expect(e.canHostTournament(c,'free')).toBe(false);
 const {localContestJoinService,bindGuest}=load('src/services/guest-join.ts');
 const joined=await localContestJoinService(()=>[c]).lookup('abc234');
 const identity=bindGuest({guestId:null,bindings:[]},joined,'p1','Sam',()=> 'guest');
 store.setState({contests:[c]});const b=identity.bindings[0];store.getState().updateScore(b.contestId,b.groupId,b.playerId,1,4);
 expect(store.getState().contests[0].rounds[1].groups[1].players[0].scores[0]).toBe(4);
 expect(store.getState().contests[0].games).toEqual(['skins']);
});
test('purchase, restore and sync derive and clear TD/Pro status',async()=>{
 let info={entitlements:{active:{'SnapScore TD':{}}}};const state={tier:'free',setTier:t=>{state.tier=t;}};
 const purchases={setLogLevel:()=>{},configure:()=>{},addCustomerInfoUpdateListener:()=>{},getCustomerInfo:async()=>info,purchasePackage:async()=>({customerInfo:info}),restorePurchases:async()=>info};
 const svc=load('src/services/purchases.ts',{'react-native':{Platform:{OS:'ios'},NativeModules:{RNPurchases:{}}},'@react-native-async-storage/async-storage':{getItem:async()=>null,setItem:async()=>{}},'@sentry/react-native':{},'react-native-purchases':{__esModule:true,default:purchases,LOG_LEVEL:{DEBUG:1},PURCHASES_ERROR_CODE:{}},'../stores/scan-store':{useScanStore:{getState:()=>state}},'../stores/persisted-keys':{TD_CONVERSION_SEEN_KEY:'td-seen'},'./posthog-log':{posthogAppLogger:{tournamentDirectorEntitlementStarted:jest.fn()}},'./td-conversion':{tdConversionEvent:()=>null},'./entitlements':entitlement()});
 global.__DEV__=false;const previous=process.env.EXPO_PUBLIC_REVENUECAT_APPLE_KEY;process.env.EXPO_PUBLIC_REVENUECAT_APPLE_KEY='test-only';
 try{await svc.initPurchases();expect(state.tier).toBe('td');expect(await svc.purchasePackage({})).toBe(true);expect(await svc.restorePurchases()).toBe(true);info={entitlements:{active:{'SnapScore Pro':{}}}};await svc.syncProStatus();expect(state.tier).toBe('pro');info={entitlements:{active:{}}};await svc.syncProStatus();expect(state.tier).toBe('free');}finally{if(previous===undefined)delete process.env.EXPO_PUBLIC_REVENUECAT_APPLE_KEY;else process.env.EXPO_PUBLIC_REVENUECAT_APPLE_KEY=previous;delete global.__DEV__;}
});
test('trial eligibility fails closed and never grants a second trial to ineligible products',async()=>{
 const check=jest.fn(async()=>({'pro-year':{status:2},'td-year':{status:1}}));
 const plans=load('src/services/paywall-plans.ts',{'../ui/paywall-copy':load('src/ui/paywall-copy.ts'),'react-native-purchases':{__esModule:true,default:{checkTrialOrIntroductoryPriceEligibility:check},INTRO_ELIGIBILITY_STATUS:{INTRO_ELIGIBILITY_STATUS_ELIGIBLE:2}}});
 const pkg=id=>({product:{identifier:id,introPrice:{price:0,periodUnit:'DAY',periodNumberOfUnits:7}}});
 expect(await plans.eligibleAnnualTrials({annual:pkg('pro-year'),td_annual:pkg('td-year')})).toEqual({'pro-year':true,'td-year':false});
 check.mockRejectedValueOnce(Error('offline'));expect(await plans.eligibleAnnualTrials({annual:pkg('pro-year')})).toEqual({});
});
test('OCR withdrawal while reading and exhausted allowance both block the edge call',async()=>{
 let consent=true,allowed=true;const invoke=jest.fn(),read=jest.fn(async()=>{consent=false;return 'photo';});
 const cloud=load('src/services/claude-ocr.ts',{'../stores/settings-store':{useSettingsStore:{getState:()=>({ocrConsent:consent})}},'../stores/scan-store':{useScanStore:{getState:()=>({useScan:()=>allowed})}},'expo-file-system/legacy':{readAsStringAsync:read,EncodingType:{Base64:1}},'../db/supabase':{supabase:{functions:{invoke}}},'./ocr-review':{}});
 await expect(cloud.recognizeWithClaude('x')).rejects.toThrow(/consent/);expect(invoke).not.toHaveBeenCalled();
 consent=true;allowed=false;read.mockResolvedValue('photo');await expect(cloud.recognizeWithClaude('x')).rejects.toThrow(/limit/);expect(invoke).not.toHaveBeenCalled();
});
function screenHarness(path,tier,contest=fixture(),td=true) {
 const e=entitlement();e.setTdEnabled(td);const theme=load('src/ui/theme.ts'),types=load('src/engine/types.ts',{'../services/entitlements':e});
 const push=jest.fn(),save=jest.fn(),states=[],refs=[];let cursor=0,refCursor=0;
 const react={useState:init=>{const i=cursor++;if(!(i in states))states[i]=typeof init==='function'?init():init;return [states[i],v=>{states[i]=typeof v==='function'?v(states[i]):v;}];},useMemo:f=>f(),useEffect:()=>{},useCallback:f=>f,useRef:init=>{const i=refCursor++;return refs[i]??={current:init};}};
 const jsx=(type,props)=>({type,props});const deps={react,'react/jsx-runtime':{jsx,jsxs:jsx},'react-native':new Proxy({Platform:{OS:'ios'}},{get:(o,k)=>o[k]||k}),'expo-router':{Redirect:'Redirect',useFocusEffect:()=>{},useRouter:()=>({push,back:()=>{},replace:()=>{}}),useLocalSearchParams:()=>({id:'c'})},'react-native-safe-area-context':{SafeAreaView:'SafeAreaView'},'lucide-react-native':{},'expo-haptics':{impactAsync:()=>{},notificationAsync:()=>{},ImpactFeedbackStyle:{Light:1},NotificationFeedbackType:{Success:1}}};
 for(const depth of ['../..','../../..'])Object.assign(deps,{
  [depth+'/src/config/features']:{COURSE_SEARCH_ENABLED:false},[depth+'/src/config/auth']:{REAL_AUTH_CONFIGURED:false},[depth+'/src/stores/auth-store']:{useAuthStore:Object.assign(f=>f({user:null}),{getState:()=>({})})},[depth+'/src/ui/CourseSearch']:{__esModule:true,default:()=>null},
  'expo-crypto':{randomUUID:()=> '00000000-0000-4000-8000-000000000001'},[depth+'/src/stores/scan-store']:{useScanStore:f=>f({tier})},[depth+'/src/services/entitlements']:e,[depth+'/src/ui/theme']:theme,[depth+'/src/engine/contest-validation']:{playHasStarted:c=>(c.rounds??[{groups:c.groups}]).some(r=>r.groups.some(g=>g.players.some(p=>p.scores.some(n=>n>0))))},[depth+'/src/engine/types']:types,[depth+'/src/ui/AnimatedPressable']:{AnimatedPressable:'Pressable'},
  [depth+'/src/stores/contest-store']:{useContestStore:f=>f({contests:contest ? [contest] : [],updateContest:save,addContest:save,addRound:save}),defaultCourse:()=>({name:'Course',holes:Array.from({length:18},(_,i)=>({num:i+1,par:4,hcp:i+1}))}),generateId:()=>String(Math.random())},
 });
 const Screen=load(path,deps).default;
 const render = () => {
  cursor = refCursor = 0;
  let root = Screen();
  // A route may wait for the store before mounting the form that owns its draft.
  while (root && typeof root.type === 'function') root = root.type(root.props);
  return root;
 };
 return {render,hydrate:value=>{contest=value;},push,save,states};
}
function nodes(n){if(!n||typeof n!=='object')return [];return Array.isArray(n)?n.flatMap(nodes):[n,...nodes(n.props?.children)];}
function textOf(n){if(n==null)return '';if(typeof n!=='object')return String(n);if(Array.isArray(n))return n.map(textOf).join('');return textOf(n.props?.children);}
function button(tree,label){const found=nodes(tree).find(n=>n.type==='Pressable'&&textOf(n).includes(label));expect(found).toBeDefined();return found;}
test('an edit deep link waits for the saved round and preserves its premium game and recorded score for a free user',()=>{
 const h=screenHarness('app/contest/[id]/edit.tsx','free',null);
 expect(textOf(h.render())).toContain('Contest not found.');
 expect(h.save).not.toHaveBeenCalled();
 const c=fixture();
 c.groups[0].players[0].scores[4]=5;
 h.hydrate(c);
 button(h.render(),'Save Changes').props.onPress();
 expect(h.push).not.toHaveBeenCalled();
 expect(h.save).toHaveBeenCalledTimes(1);
 const [id, saved]=h.save.mock.calls[0];
 expect(id).toBe(c.id);
 expect(saved.games).toEqual(c.games);
 expect(saved.groups).toMatchObject(c.groups);
});
test('actual edit picker gates adding premium games and groups; existing premium game remains saved',()=>{
 const c=fixture();c.groups=[c.groups[0]];c.rounds=undefined;c.isTournament=false;
 const h=screenHarness('app/contest/[id]/edit.tsx','free',c);let tree=h.render();
 button(tree,'Nassau').props.onPress();expect(h.push).toHaveBeenLastCalledWith('/paywall');
 button(tree,'Add Group').props.onPress();expect(h.push).toHaveBeenLastCalledWith('/paywall?tier=td');
 // Removing an existing premium game is allowed; adding it again requires Pro.
 const skins=nodes(tree).find(n=>n.type==='Pressable'&&textOf(n).includes('🔒 Skins')&&!textOf(n).includes('Carryover'));
 skins.props.onPress();tree=h.render();button(tree,'🔒 Skins').props.onPress();expect(h.push).toHaveBeenLastCalledWith('/paywall');
 const pro=screenHarness('app/contest/[id]/edit.tsx','pro',c);button(pro.render(),'Nassau').props.onPress();expect(pro.push).not.toHaveBeenCalled();
 const td=screenHarness('app/contest/[id]/edit.tsx','td',c);button(td.render(),'Add Group').props.onPress();expect(td.push).not.toHaveBeenCalled();expect(textOf(td.render())).toContain('Add Group');
});
test('consent prompt persists decline and allows settings withdrawal without repeat network access',async()=>{
 let choice=null;const update=jest.fn((key,v)=>choice=v),alert=jest.fn();
 const svc=load('src/services/ocr-consent.ts',{'react-native':{Alert:{alert}},'../stores/settings-store':{useSettingsStore:{persist:{rehydrate:async()=>{}},getState:()=>({ocrConsent:choice,updateSetting:update})}}});
 const pending=svc.requestOCRConsent();await Promise.resolve();await Promise.resolve();expect(alert).toHaveBeenCalledTimes(1);
 expect(alert.mock.calls[0][1]).toContain('Anthropic (Claude)');alert.mock.calls[0][2][0].onPress();expect(await pending).toBe(false);expect(await svc.requestOCRConsent()).toBe(false);expect(alert).toHaveBeenCalledTimes(1);
 choice=true;expect(await svc.requestOCRConsent()).toBe(true);choice=false;expect(await svc.requestOCRConsent()).toBe(false);
});
test('scan allowance uses local calendar rollover and TD includes unlimited access',()=>{
 jest.useFakeTimers();try{
 jest.setSystemTime(new Date(2026,9,31,23,59));const store=load('src/stores/scan-store.ts',{'../services/entitlements':entitlement(),'./persisted-keys':load('src/stores/persisted-keys.ts'),zustand:require('zustand'),'zustand/middleware':persistence,'@react-native-async-storage/async-storage':{}}).useScanStore;
 for(let i=0;i<3;i++)expect(store.getState().useScan()).toBe(true);expect(store.getState().canScan()).toBe(false);
 jest.setSystemTime(new Date(2026,10,1,0,0));expect(store.getState().getRemainingFreeScans()).toBe(3);expect(store.getState().useScan()).toBe(true);expect(store.getState().scanMonth).toBe('2026-11');
 store.getState().setTier('td');expect(store.getState().isPro).toBe(true);expect(store.getState().isTD).toBe(true);expect(store.getState().getRemainingFreeScans()).toBe(Infinity);
 }finally{jest.useRealTimers();}
});
test('actual add-round action requires TD and permits TD',()=>{
 const free=screenHarness('app/contest/[id]/tournament-rounds.tsx','free');button(free.render(),'Add Round').props.onPress();expect(free.save).not.toHaveBeenCalled();expect(free.push).toHaveBeenLastCalledWith('/paywall?tier=td');
 const td=screenHarness('app/contest/[id]/tournament-rounds.tsx','td');button(td.render(),'Add Round').props.onPress();expect(td.save).toHaveBeenCalledWith('c','Round 3');
});
test('subscription cache survives offline restart and migrates existing Pro users consistently',()=>{
 let options;
 const store=load('src/stores/scan-store.ts',{'../services/entitlements':entitlement(),'./persisted-keys':load('src/stores/persisted-keys.ts'),zustand:require('zustand'),'zustand/middleware':{persist:(f,o)=>{options=o;return f;},createJSONStorage:()=>({})},'@react-native-async-storage/async-storage':{}}).useScanStore;
 expect(options.migrate({isPro:true,scansUsed:1})).toMatchObject({tier:'pro',isPro:true,isTD:false,scanMonth:''});
 store.getState().setTier('td');expect(options.partialize(store.getState())).toMatchObject({tier:'td',isPro:true,isTD:true});
 store.getState().setTier('free');expect(options.partialize(store.getState())).toMatchObject({tier:'free',isPro:false,isTD:false});
});
test('free result sharing uses the selected tournament round scores',async()=>{
 const file='app/contest/[id]/settlement.tsx';const source=ts.createSourceFile(file,read(file),ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
 let handler;
 function visit(node){if(ts.isJsxElement(node)&&node.openingElement.tagName.getText(source)==='Pressable'&&node.children.map(c=>c.getText(source)).join('').includes('Share results (free)'))handler=node.openingElement.attributes.properties.find(p=>p.name?.getText(source)==='onPress').initializer.expression.getText(source);ts.forEachChild(node,visit);}visit(source);
 const contest=fixture();contest.rounds=JSON.parse(JSON.stringify(contest.rounds));contest.rounds[1].groups[1].players[0].scores[0]=4;
 const Share={share:jest.fn()},webAnalytics={capture:jest.fn()};await require('vm').runInNewContext('('+handler+')()',{contest,Share,webAnalytics});expect(Share.share).toHaveBeenCalledWith({message:expect.stringContaining('Guest 1: 4')});
});
test('quick start and scan quick settle add only free games for a free user',()=>{
 const e=entitlement();expect(e.defaultRoundGames('free')).toEqual(['stroke_play']);expect(e.defaultRoundGames('pro')).toEqual(['stroke_play','skins']);expect(e.defaultRoundGames('td')).toEqual(['stroke_play','skins']);
 for(const file of ['app/(tabs)/index.tsx','app/scan/review.tsx'])expect(read(file)).toContain('defaultRoundGames(');
});

// AUG-1601 round 2: with Tournament Director off, the direct routes and existing multi-group contests behave.
test('tournament-rounds route with TD off: free/pro are redirected and nothing is saved; a TD account no longer converts on render',()=>{
 const flat=()=>{const c=fixture();c.isTournament=false;c.rounds=undefined;c.currentRound=undefined;return c;};
 for(const tier of ['free','pro']){const h=screenHarness('app/contest/[id]/tournament-rounds.tsx',tier,flat(),false);const tree=h.render();
  expect(h.save).not.toHaveBeenCalled();expect(tree.type).toBe('Redirect');expect(tree.props.href).toBe('/contest/c');}
 const td=screenHarness('app/contest/[id]/tournament-rounds.tsx','td',flat(),false);td.render();expect(td.save).not.toHaveBeenCalled();
});
test('edit screen with TD off: no Add Group for free/pro, an existing multi-group contest still edits, and a TD account keeps Add Group',()=>{
 const c=fixture();// two groups, tournament
 for(const tier of ['free','pro']){const h=screenHarness('app/contest/[id]/edit.tsx',tier,c,false);const t=h.render();expect(textOf(t)).not.toContain('Add Group');expect(h.push).not.toHaveBeenCalled();}
 const td=screenHarness('app/contest/[id]/edit.tsx','td',c,false);expect(textOf(td.render())).toContain('Add Group');
 const e=entitlement();e.setTdEnabled(false);expect(e.canHostTournament(c,'td')).toBe(true);
});
test('add round with TD off for a TD account still works and never routes to the paywall',()=>{
 const td=screenHarness('app/contest/[id]/tournament-rounds.tsx','td',fixture(),false);button(td.render(),'Add Round').props.onPress();
 expect(td.save).toHaveBeenCalledWith('c','Round 3');expect(td.push).not.toHaveBeenCalled();
 const free=screenHarness('app/contest/[id]/tournament-rounds.tsx','free',fixture(),false);expect(textOf(free.render())).not.toContain('Add Round');
});
