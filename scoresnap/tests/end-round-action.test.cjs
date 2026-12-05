const React = require('react');
const { act, create } = require('react-test-renderer');
const loadTs = require('./helpers/load-ts.cjs');
global.IS_REACT_ACT_ENVIRONMENT = true;

function setup({ contest = {}, role = 'host', guestBound = false, memberStatus = 'approved', anonymous = false, statusSheet = false, visible = true } = {}) {
  const round = { id: 'round', status: 'active', creatorId: 'owner', eventKind: 'ordinary', groups: [{players: [{ scores: [3, 0] }]}], ...contest };
  const endRoundEarly = jest.fn(async () => {});
  const resumeRound = jest.fn(async () => {});
  const showAlert = jest.fn();
  const onRoundChanged = jest.fn();
  const picker = state => select => select(state);
  const load = loadTs({
    '@/services/platform-alert': {showAlert},
    'react-native-safe-area-context': { useSafeAreaInsets: () => ({bottom: 20}) },
    './OnlineSyncPanel': {OnlineSyncPanel: 'OnlineSyncPanel'},
    './LiveShare': {LiveShare: 'LiveShare'},
    './WebLinks': {WebLinks: 'WebLinks'},
    'react-native': { Platform: {OS: 'web'}, Pressable: 'Pressable', Text: 'Text', View: 'View', ScrollView: 'ScrollView', StyleSheet: { create: value => value } },
    './SafeScreen': { FullScreenSheet: 'Modal', SheetSurface: 'Surface' },
    '../stores/auth-store': { useAuthStore: picker({user: {id: 'owner'}, isAnonymous: anonymous}) },
    '../stores/online-store': { useOnlineStore: picker({events: {round: {membership: {role, status: memberStatus}}}}) },
    '../stores/guest-store': { useGuestStore: picker({bindings: guestBound ? [{contestId: 'round'}] : []}) },
    '../stores/contest-store': { useContestStore: {getState: () => ({endRoundEarly, resumeRound})} },
  });
  const { EndRoundAction } = load('src/ui/EndRoundAction.tsx');
  let tree;
  const screen = statusSheet
    ? React.createElement(load('src/ui/RoundStatusSheet.tsx').RoundStatusSheet, {contest: round, visible, onClose: onRoundChanged})
    : React.createElement(EndRoundAction, {contest: round, onRoundChanged});
  act(() => { tree = create(screen); });
  const button = name => tree.root.findByProps({testID: name});
  return { tree, button, endRoundEarly, resumeRound, showAlert, onRoundChanged };
}
beforeEach(() => jest.spyOn(console, 'error').mockImplementation((...args) => {
  if (!String(args[0]).startsWith('react-test-renderer is deprecated')) throw Error(args.join(' '));
}));
afterEach(() => jest.restoreAllMocks());

test.each([
  {role: 'player'}, {guestBound: true}, {contest: {isTournament: true}},
  {contest: {eventKind: 'tournament'}}, {contest: {status: 'completed'}},
])('the end action is absent when unauthorized (%j)', input => {
  expect(setup(input).tree.toJSON()).toBeNull();
});
test('a scoreless card can be reviewed, cancelled without saving, then ended explicitly', async () => {
  const {tree, button, endRoundEarly, onRoundChanged} = setup({contest: {groups: [{players: [{scores: [0,0]}]}]}});
  act(() => button('end-round').props.onPress());
  expect(JSON.stringify(tree.toJSON())).toContain('No scores have been recorded.');
  expect(JSON.stringify(tree.toJSON())).toContain('You can resume this round later.');
  act(() => button('end-round-cancel').props.onPress());
  expect(tree.root.findAllByProps({testID: 'end-round-confirm'})).toHaveLength(0);
  expect(endRoundEarly).not.toHaveBeenCalled();
  act(() => button('end-round').props.onPress());
  await act(async () => button('end-round-confirm').props.onPress());
  expect(endRoundEarly).toHaveBeenCalledWith('round');
  expect(onRoundChanged).toHaveBeenCalledTimes(1);
});
test('a refused close stays open, and concurrent confirmation sends only one retry', async () => {
  const {tree, button, endRoundEarly, onRoundChanged} = setup();
  endRoundEarly.mockRejectedValueOnce(new Error('Sync the scores first.'));
  act(() => button('end-round').props.onPress());
  expect(JSON.stringify(tree.toJSON())).toContain('Unplayed holes stay blank');
  expect(JSON.stringify(tree.toJSON())).toContain('You can resume this round later.');
  await act(async () => button('end-round-confirm').props.onPress());
  expect(tree.root.findByProps({accessibilityRole:'alert'}).props.children).toBe('Sync the scores first.');
  expect(onRoundChanged).not.toHaveBeenCalled();
  let finish;
  endRoundEarly.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  await act(async () => {
    const submit = button('end-round-confirm').props.onPress;
    const first = submit();
    const second = submit();
    tree.root.findByType('Modal').props.onRequestClose();
    expect(button('end-round-confirm')).toBeDefined();
    finish();
    await Promise.all([first,second]);
  });
  expect(endRoundEarly).toHaveBeenCalledTimes(2);
  expect(onRoundChanged).toHaveBeenCalledTimes(1);
});

const ended = {status: 'completed', completionReason: 'ended_early', endedAt: '2026-12-01T12:01:00Z'};

test.each([
  {role: 'player'}, {role: 'scorer'}, {role: 'spectator'}, {guestBound: true},
  {memberStatus: 'pending'}, {anonymous: true}, {contest: {isTournament: true}},
  {contest: {eventKind: 'tournament'}}, {contest: {completionReason: undefined}},
])('a stored terminal card exposes no recovery to an ineligible actor or event (%j)', input => {
  const {tree, resumeRound} = setup({...input, contest: {...ended, ...input.contest}});
  expect(tree.root.findAllByProps({testID: 'resume-round'})).toHaveLength(0);
  expect(resumeRound).not.toHaveBeenCalled();
});

test('a freshly mounted ended card with no strokes offers a one-press resume for the same end generation', async () => {
  const {tree, button, resumeRound, endRoundEarly, onRoundChanged} = setup({
    contest: {...ended, groups: [{players: [{scores: [0,0]}]}]},
  });
  expect(tree.root.findAllByType('Modal')).toHaveLength(0);
  expect(button('resume-round').props.accessibilityLabel).toBe('Resume round');
  let finish, first, duplicate;
  resumeRound.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  const press = button('resume-round').props.onPress;
  act(() => { first = press(); duplicate = press(); });
  expect(resumeRound).toHaveBeenCalledTimes(1);
  expect(resumeRound).toHaveBeenCalledWith('round', ended.endedAt);
  expect(button('resume-round').props.accessibilityState).toEqual({disabled:true, busy:true});
  expect(onRoundChanged).not.toHaveBeenCalled();
  await act(async () => { finish(); await Promise.all([first, duplicate]); });
  expect(onRoundChanged).toHaveBeenCalledTimes(1);
  expect(endRoundEarly).not.toHaveBeenCalled();
});
test('a declined resume keeps the recorded card and action available for retry', async () => {
  const {button, resumeRound, showAlert, onRoundChanged} = setup({contest: ended});
  resumeRound.mockRejectedValueOnce(new Error('This round changed on another device.'));
  await act(async () => button('resume-round').props.onPress());
  expect(showAlert).toHaveBeenCalledWith('Unable to resume round', 'This round changed on another device.');
  expect(onRoundChanged).not.toHaveBeenCalled();
  expect(button('resume-round').props.accessibilityState.disabled).toBe(false);
  await act(async () => button('resume-round').props.onPress());
  expect(resumeRound).toHaveBeenCalledTimes(2);
  expect(onRoundChanged).toHaveBeenCalledTimes(1);
});

test('an open Round status sheet resumes from above its sharing controls and dismisses only after the store accepts', async () => {
  const {tree, button, resumeRound, onRoundChanged} = setup({contest: ended, statusSheet:true});
  const entries = tree.root.findByType('ScrollView').children;
  expect(entries[0].props.contest.id).toBe('round');
  expect(entries[1].type).toBe('OnlineSyncPanel');
  expect(onRoundChanged).not.toHaveBeenCalled();
  await act(async () => button('resume-round').props.onPress());
  expect(resumeRound).toHaveBeenCalledWith('round', ended.endedAt);
  expect(onRoundChanged).toHaveBeenCalledTimes(1);
});
test('the hidden status sheet does not leave a second recovery button behind the active scorecard', () => {
  const {tree} = setup({contest: ended, statusSheet:true, visible:false});
  expect(tree.root.findAllByProps({testID: 'resume-round'})).toHaveLength(0);
});
