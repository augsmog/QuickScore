import { Image, StyleSheet, Text, View, type ImageStyle, type StyleProp, useWindowDimensions } from 'react-native';
import { create } from 'zustand';
import { liveRoundCourse } from '../engine/contest-results';
import type { Contest } from '../stores/contest-store';
import { FONTS } from './theme';

export const CLUBHOUSE = {
  deep: '#143C2E', ink: '#21352A', rule: '#CBC5B6',
  cream: '#FAF4E8', paperInk: '#FAF2DD', muted: '#536153',
} as const;

// The view is shared by Home, Scorecard and Leaderboard. A tournament's next round starts on hole one.
const useViewedHoles = create<Record<string, number>>(() => ({}));
function roundKey(contest: Pick<Contest, 'id' | 'currentRound'>) {
  return JSON.stringify([contest.id, contest.currentRound ?? 1]);
}
function clampHole(contest: Contest, hole = 1) {
  return Math.max(1, Math.min(hole, liveRoundCourse(contest).holes.length));
}
export function currentClubhouseHole(contest: Contest) {
  return clampHole(contest, useViewedHoles.getState()[roundKey(contest)]);
}
export function useClubhouseHole(contest?: Contest) {
  return useViewedHoles(s => contest ? clampHole(contest, s[roundKey(contest)]) : 1);
}
export function viewClubhouseHole(contest: Contest, value: number) {
  if (!Number.isInteger(value)) return;
  const hole = clampHole(contest, value);
  if (currentClubhouseHole(contest) !== hole) useViewedHoles.setState({ [roundKey(contest)]: hole });
}

export function ClubhouseHoleArt({ par, style }: { par?: number | null; style?: StyleProp<ImageStyle> }) {
  const source = par === 3 ? require('../../assets/clubhouse/club-hole-3.webp')
    : par === 4 ? require('../../assets/clubhouse/club-hole-4.webp')
    : par === 5 ? require('../../assets/clubhouse/club-hole-5.webp') : null;
  return source ? <Image testID={`clubhouse-hole-art-par-${par}`} accessible={false} accessibilityElementsHidden importantForAccessibility="no-hide-descendants" source={source} resizeMode="contain" style={style} /> : null;
}

export function ClubhouseHoleHeader({ contest, title }: { contest: Contest; title?: string }) {
  const current = useClubhouseHole(contest);
  const course = liveRoundCourse(contest);
  const hole = course.holes[current - 1];
  const holeNumber = hole?.num ?? current;
  const compact = useWindowDimensions().height < 700;
  return <View testID={title ? 'clubhouse-board-plate' : 'clubhouse-score-plate'} style={[styles.plate, compact && styles.compact, title && styles.board]}>
    <ClubhouseHoleArt par={hole?.par} style={[styles.art, title ? styles.boardArt : null]} />
    <View style={styles.folio}><View style={styles.line} /><Text style={styles.caption}>{title ? course.name : 'HOLE'}</Text></View>
    <Text accessibilityRole="header" accessibilityLabel={title ?? `Hole ${holeNumber}`} style={[styles.title, !title && styles.number, !title && compact && { fontSize: 53 }]}>{title ?? String(holeNumber).padStart(2, '0')}</Text>
    {!title && <View style={styles.facts}>
      <Text style={styles.fact}>Par <Text style={styles.value}>{hole?.par ?? '—'}</Text></Text>
      <Text style={[styles.fact, styles.detail]}>Hcp <Text style={styles.value}>{hole?.hcp ?? '—'}</Text></Text>
      {typeof hole?.yards === 'number' && hole.yards > 0 && <Text style={[styles.fact, styles.detail]}><Text style={styles.value}>{hole.yards}</Text> yds</Text>}
    </View>}
  </View>;
}

const styles = StyleSheet.create({
  plate: { position: 'relative', backgroundColor: CLUBHOUSE.deep, paddingHorizontal: 21, paddingVertical: 10, minHeight: 139, justifyContent: 'space-between', overflow: 'hidden' },
  compact: { minHeight: 106, paddingVertical: 5 },
  board: { minHeight: 109, justifyContent: 'center', gap: 7 },
  art: { position: 'absolute', right: 3, top: '1%', width: '65%', height: '82%' },
  boardArt: { width: '40%', height: '96%', opacity: 0.8 },
  folio: { flexDirection: 'row', alignItems: 'center', gap: 7 },
  line: { width: 18, height: 1, backgroundColor: '#BFC9A2' },
  caption: { color: '#DFE3CA', fontFamily: FONTS.semibold, fontSize: 11, letterSpacing: 1.6, textTransform: 'uppercase' },
  title: { color: CLUBHOUSE.paperInk, fontFamily: FONTS.headline, fontSize: 34, letterSpacing: -1.4 },
  number: { fontSize: 65, lineHeight: 74, letterSpacing: -4, includeFontPadding: false },
  facts: { flexDirection: 'row', alignItems: 'center', gap: 11 },
  fact: { color: CLUBHOUSE.paperInk, fontFamily: FONTS.regular, fontSize: 13 },
  detail: { paddingLeft: 10, borderLeftWidth: 1, borderLeftColor: '#79917B' },
  value: { fontFamily: FONTS.bold },
});
