const fs = require('fs');
const assert = require('node:assert');

const src = fs.readFileSync('app/contest/[id]/leaderboard.tsx', 'utf8');
const start = src.indexOf('testID="leaderboard-rank-toggle"');
const block = src.slice(start, src.indexOf(') : null;', start));

test('the Clubhouse ranking selector keeps both choices visible with full touch targets', () => {
  assert.ok(start > 0);
  assert.match(block, /\["gross", "net"\]/);
  assert.match(block, /minHeight: 44/);
  assert.match(block, /minWidth: 52/);
  assert.match(block, /accessibilityState=\{\{ selected \}\}/);
});

test('selected rank mode has high contrast and the control uses the shared surface tokens', () => {
  assert.match(block, /borderColor: COLORS\.sheetBorder/);
  assert.match(block, /borderRadius: RADII\.sm/);
  assert.match(block, /backgroundColor: selected \? COLORS\.primary : "transparent"/);
  assert.match(block, /color: selected \? COLORS\.onPrimary : COLORS\.textDim/);
});
