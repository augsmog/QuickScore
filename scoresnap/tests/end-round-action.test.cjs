const React = require('react');
const { act, create } = require('react-test-renderer');
const loadTs = require('./helpers/load-ts.cjs');
global.IS_REACT_ACT_ENVIRONMENT = true;

function setup({ contest = {}, role = 'host', guestBound = false } = {}) {
  const round = { id: 'round', status: 'active', creatorId: 'owner', eventKind: 'ordinary', groups: [{players: [{ scores: [3, 0] }]}], ...contest };
  const endRoundEarly = jest.fn(async () => {});
  const onEnded = jest.fn();
  const picker = state => select => select(state);
  const load = loadTs({
    'react-native': { Pressable: 'Pressable', Text: 'Text', View: 'View', ScrollView: 'ScrollView', StyleSheet: { create: value => value } },
    './SafeScreen': { FullScreenSheet: 'Modal', SheetSurface: 'Surface' },
    '../stores/auth-store': { useAuthStore: picker({user: {id: 'owner'}, isAnonymous: false}) },
    '../stores/online-store': { useOnlineStore: picker({events: {round: {membership: {role, status: 'approved'}}}}) },
    '../stores/guest-store': { useGuestStore: picker({bindings: guestBound ? [{contestId: 'round'}] : []}) },
    '../stores/contest-store': { useContestStore: {getState: () => ({endRoundEarly})} },
  });
  const { EndRoundAction } = load('src/ui/EndRoundAction.tsx');
  let tree;
  act(() => { tree = create(React.createElement(EndRoundAction, {contest: round, onEnded})); });
  const button = name => tree.root.findByProps({testID: name});
  return { tree, button, endRoundEarly, onEnded };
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
  const {tree, button, endRoundEarly, onEnded} = setup({contest: {groups: [{players: [{scores: [0,0]}]}]}});
  act(() => button('end-round').props.onPress());
  expect(JSON.stringify(tree.toJSON())).toContain('No scores have been recorded.');
  act(() => button('end-round-cancel').props.onPress());
  expect(tree.root.findAllByProps({testID: 'end-round-confirm'})).toHaveLength(0);
  expect(endRoundEarly).not.toHaveBeenCalled();
  act(() => button('end-round').props.onPress());
  await act(async () => button('end-round-confirm').props.onPress());
  expect(endRoundEarly).toHaveBeenCalledWith('round');
  expect(onEnded).toHaveBeenCalledTimes(1);
});
test('a refused close stays open, and concurrent confirmation sends only one retry', async () => {
  const {tree, button, endRoundEarly, onEnded} = setup();
  endRoundEarly.mockRejectedValueOnce(new Error('Sync the scores first.'));
  act(() => button('end-round').props.onPress());
  expect(JSON.stringify(tree.toJSON())).toContain('Unplayed holes stay blank');
  await act(async () => button('end-round-confirm').props.onPress());
  expect(tree.root.findByProps({accessibilityRole:'alert'}).props.children).toBe('Sync the scores first.');
  expect(onEnded).not.toHaveBeenCalled();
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
  expect(onEnded).toHaveBeenCalledTimes(1);
});
