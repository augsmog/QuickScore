const fs = require('node:fs');
const home = fs.readFileSync('app/(tabs)/index.tsx', 'utf8');

test('Home exposes a vertical catalog with a named button, description and detail action for each game', () => {
  const start = home.indexOf('{ALL_GAMES.map(game =>');
  expect(start).toBeGreaterThan(-1);
  const row = home.slice(start, home.indexOf('</Pressable>', start));
  expect(row).toContain('accessibilityRole="button"');
  expect(row).toContain('accessibilityLabel={game.name}');
  expect(row).toContain('onPress={() => setSelectedGame(game)}');
  expect(row).toContain('{game.desc}');
  expect(row).not.toContain('numberOfLines');
  expect(home).not.toContain('snapToInterval');
});
