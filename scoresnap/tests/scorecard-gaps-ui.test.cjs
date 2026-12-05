const React = require('react');
const { create, act } = require('react-test-renderer');
const load = require('./helpers/load-ts.cjs')({
  'react-native': { View: 'View', Text: 'Text', Pressable: 'Pressable', StyleSheet: {create: styles => styles} },
});
const { ScorecardGaps } = load('src/ui/ScorecardGaps.tsx');
const { scorecardCompleteness } = load('src/services/scorecard-completeness.ts');
global.IS_REACT_ACT_ENVIRONMENT = true;
beforeEach(() => jest.spyOn(console, 'error').mockImplementation((...args) => {
  if (!String(args[0]).startsWith('react-test-renderer is deprecated')) throw Error(args.join(' '));
}));
afterEach(() => jest.restoreAllMocks());

function mount(summary) {
  const onReview = jest.fn();
  let root;
  act(() => {root = create(React.createElement(ScorecardGaps, {summary, onReview, ended:true}));});
  return { root, onReview, click: id => act(() => root.root.findByProps({testID:id}).props.onPress()),
    text: () => root.root.findAllByType('Text').map(t => t.children.join('')).join(' ') };
}
function makeCard(holes, scores) {
  return { course:{name:'Nine', holes:holes.map((num, i) => ({num, par:4, hcp:i+1}))},
    groups:[{id:'g',players:Object.entries(scores).map(([name, scores]) => ({id:name, name, handicap:0, scores}))}],
    games:['stroke_play'], betUnit:1 };
}
test('ended card names each missing player, distinguishes a blank between recorded holes, and opens the physical hole by its index', () => {
  const card = makeCard([10,11,12,13,14,15,16,17,18], {
    Augie:[4,4,0,4,4], Sam:[4,0,0,0,4], Lee:[4,0,0,0,4], Pat:[4,0,0,0,4], Morgan:[4,0,0,0,4],
  });
  const view = mount(scorecardCompleteness(card));
  expect(view.text()).toContain('No scores for Sam, Lee, Pat and 1 more');
  expect(view.text()).toContain('No scores recorded. Earlier and later holes have scores.');
  expect(view.text()).toContain('No scores recorded on holes 15–18.');
  expect(view.text()).not.toContain('Morgan');
  view.click('show-all-missing-scores');
  expect(view.text()).toContain('No scores for Sam, Lee, Pat, Morgan');
  expect(view.text()).toContain('Hole 13');
  view.click('review-missing-hole-13');
  expect(view.onReview).toHaveBeenCalledWith(4);
  expect(card.groups[0].players[1].scores[3]).toBe(0);
});
test('a finished complete or empty stroke card never invents a missing player; a pending game input is identified separately', () => {
  const complete = scorecardCompleteness(makeCard([1,2,3], {Lee:[3,3,3], Pat:[4,4,4]}));
  expect(mount(complete).root.toJSON()).toBeNull();
  const empty = mount(scorecardCompleteness(makeCard([1,2,3], {Lee:[], Pat:[]})));
  expect(empty.text()).toBe('No scores recorded');
  const pending = mount({...complete, sideGameInputs:'pending'});
  expect(pending.text()).toContain('A game still needs its required inputs');
  expect(pending.text()).not.toContain('Missing scores');
});
