import { useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import type { ScorecardCompleteness } from '../services/scorecard-completeness';
import { COLORS, FONTS } from './theme';

// Use course labels for the copy and the separate score-array index for navigation.
function holeRanges(holes: number[]) {
  const ranges: string[] = [];
  for (let i = 0; i < holes.length; i++) {
    const start = holes[i];
    while (i + 1 < holes.length && holes[i + 1] === holes[i] + 1) i++;
    ranges.push(start === holes[i] ? String(start) : `${start}–${holes[i]}`);
  }
  return ranges.join(', ');
}

export function ScorecardGaps({ summary, ended = false, disabled = false, onReview }: {
  summary: ScorecardCompleteness; ended?: boolean; disabled?: boolean; onReview: (holeIndex: number) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const { partialHoles, reviewHoles, untouchedHoles } = summary;
  const pendingInputs = summary.sideGameInputs === 'pending';
  if (summary.state === 'unknown') {
    return <Text style={styles.note}>There isn’t enough course or roster information to check every score.</Text>;
  }
  if (summary.state === 'empty') {
    return ended ? <Text style={styles.note}>No scores recorded</Text> : null;
  }
  if (summary.state === 'complete' && !pendingInputs) return null;

  const previewLimit = 2;
  const nameLimit = 3;
  const hasMore = reviewHoles.length > previewLimit || partialHoles.some(hole => hole.missingNames.length > nameLimit);
  const review = (index: number) => {
    setExpanded(false);
    onReview(index);
  };
  return <View testID={ended ? 'ended-scorecard-gaps' : 'end-round-gaps'} style={styles.section}>
    {reviewHoles.length > 0 && <Text accessibilityRole="header" style={styles.caption}>Missing scores</Text>}
    {(expanded ? reviewHoles : reviewHoles.slice(0, previewLimit)).map(hole => {
      const availableNames = hole.missingNames.filter(name => typeof name === 'string' && name.trim());
      const names = expanded ? availableNames : availableNames.slice(0, nameLimit);
      const remaining = hole.missingCount - names.length;
      const missing = hole.enteredCount === 0 ? 'No scores recorded. Earlier and later holes have scores.' : names.length
        ? `${hole.missingCount === 1 ? 'No score' : 'No scores'} for ${names.join(', ')}${remaining > 0 ? ` and ${remaining} more` : ''}`
        : `${hole.missingCount} ${hole.missingCount === 1 ? 'score is' : 'scores are'} missing.`;
      return <View key={hole.index} style={styles.row}>
        <View style={styles.rowInfo}>
          <Text style={styles.hole}>Hole {hole.hole}</Text>
          <Text style={styles.detail}>{missing}</Text>
        </View>
        <Pressable testID={`review-missing-hole-${hole.hole}`} accessibilityRole="button"
          accessibilityLabel={`Review hole ${hole.hole}`} accessibilityHint={missing}
          disabled={disabled} onPress={() => review(hole.index)} style={styles.review}>
          <Text style={styles.link}>Review hole {hole.hole}</Text>
        </Pressable>
      </View>;
    })}
    {hasMore && <Pressable testID="show-all-missing-scores" accessibilityRole="button" accessibilityState={{ expanded }}
      disabled={disabled} onPress={() => setExpanded(value => !value)} style={styles.expand}>
      <Text style={styles.link}>{expanded ? 'Show fewer details' : 'Show all missing scores'}</Text>
    </Pressable>}
    {untouchedHoles.length > 0 && <Text style={styles.note}>No scores recorded on {untouchedHoles.length === 1 ? 'hole' : 'holes'} {holeRanges(untouchedHoles)}.</Text>}
    {pendingInputs && <Text style={styles.note}>A game still needs its required inputs before results can be settled.</Text>}
  </View>;
}

const styles = StyleSheet.create({
  section: { marginVertical: 9, borderTopColor: COLORS.outline, borderTopWidth: 1 },
  caption: { fontFamily: FONTS.semibold, color: COLORS.textDim, fontSize: 14, marginTop: 10, marginBottom: 3 },
  row: { flexDirection: 'row', gap: 8, alignItems: 'center', borderBottomWidth: 1, borderBottomColor: COLORS.outline },
  rowInfo: { flex: 1, minWidth: 0, paddingVertical: 6 },
  hole: { color: COLORS.text, fontFamily: FONTS.semibold, fontSize: 16 },
  detail: { color: COLORS.text, fontFamily: FONTS.regular, fontSize: 15, lineHeight: 20 },
  review: { minHeight: 44, justifyContent: 'center', paddingHorizontal: 3, maxWidth: '40%' },
  link: { color: COLORS.primary, fontFamily: FONTS.semibold, fontSize: 15, textDecorationLine: 'underline' },
  expand: { minHeight: 44, justifyContent: 'center', alignSelf: 'flex-start' },
  note: { fontFamily: FONTS.regular, color: COLORS.textDim, fontSize: 15, lineHeight: 21, marginVertical: 7 },
});
