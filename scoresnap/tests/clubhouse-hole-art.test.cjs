const loadTs = require('./helpers/load-ts.cjs');
const course = pars => ({holes: pars.map((par, i) => ({num: i + 1, par, hcp: i + 1}))});
const assets = Object.fromEntries([3,4,5].map(par => [`../../assets/clubhouse/club-hole-${par}.webp`, `par-${par}`]));
const {ClubhouseHoleArt, currentClubhouseHole, viewClubhouseHole} = loadTs({
  ...assets,
  'react-native': { Image: 'Image', StyleSheet: {create: value => value} },
})('src/ui/ClubhouseHoleHeader.tsx');

test('Home and round tabs retain the exact viewed hole when consecutive pars match', () => {
  const round = {id: 'ordinary', course: course([4,4,3])};
  viewClubhouseHole(round, 2);
  expect(currentClubhouseHole({...round})).toBe(2);
  expect(currentClubhouseHole({...round, id: 'other'})).toBe(1);
  viewClubhouseHole(round, 200);
  expect(currentClubhouseHole(round)).toBe(3);
});
test('tournament rounds remember their own hole and clamp against the selected course', () => {
  const base = {id:'t', isTournament:true, course:course([3,4,5]), rounds: [
    {number:1, course:course([3,3,4])}, {number:2, course:course([4,5])},
  ]};
  const first = {...base, currentRound:1}, second = {...base, currentRound:2};
  viewClubhouseHole(first, 3);
  expect(currentClubhouseHole(second)).toBe(1);
  viewClubhouseHole(second, 9);
  expect(currentClubhouseHole(second)).toBe(2);
  expect(currentClubhouseHole(first)).toBe(3);
});
test('the three par values select distinct decorative assets and unknown holes receive no illustration', () => {
  for (const par of [3,4,5]) expect(ClubhouseHoleArt({par}).props).toMatchObject({
    source: `par-${par}`, accessible: false, importantForAccessibility: 'no-hide-descendants',
  });
  for (const par of [undefined,null,0,2,6,NaN]) expect(ClubhouseHoleArt({par})).toBeNull();
});
