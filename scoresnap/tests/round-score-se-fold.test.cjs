const fs = require('node:fs');
const source = file => fs.readFileSync(file, 'utf8');

// Small-height devices keep a shorter hole header and scoring rows. Hole navigation must stay
// outside the player list so it remains reachable, regardless of the number of groups or players.
test('SE-class devices have a compact hole plate and score rows inside one scrollable area', () => {
  const screen = source('app/contest/[id]/index.tsx');
  const plate = source('src/ui/ClubhouseHoleHeader.tsx');
  expect(screen).toMatch(/const veryCompact = Dimensions\.get\("window"\)\.height < 700/);
  expect(plate).toContain('const compact = useWindowDimensions().height < 700');
  const firstHeight = (src, name) => Number(src.match(new RegExp(name + ': \\{[^}]*?minHeight: (\\d+)'))[1]);
  expect(firstHeight(plate, 'compact')).toBeLessThan(firstHeight(plate, 'plate'));
  expect(firstHeight(screen, 'compactRow')).toBeLessThan(firstHeight(screen, 'playerRow'));
  expect(firstHeight(screen, 'compactRow')).toBeGreaterThanOrEqual(44);
  const list = screen.slice(screen.indexOf('<ScrollView'), screen.indexOf('</ScrollView>'));
  expect(list).toContain('<ClubhouseHoleHeader');
  expect(list).toContain('veryCompact && styles.compactRow');
  expect(list).not.toContain('testID="score-next-hole"');
  expect(screen.slice(screen.indexOf('</ScrollView>'))).toContain('testID="score-next-hole"');
});
