import { useRef, useState } from 'react';
import { showAlert } from '@/services/platform-alert';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { FullScreenSheet, SheetSurface } from './SafeScreen';
import { mayEndRoundEarly, mayResumeRound } from '../services/round-lifecycle';
import { useAuthStore } from '../stores/auth-store';
import { useContestStore, type Contest } from '../stores/contest-store';
import { useGuestStore } from '../stores/guest-store';
import { useOnlineStore } from '../stores/online-store';
import { COLORS, FONTS } from './theme';

export function useRoundActor(id: string) {
  const actorId = useAuthStore(s => s.user?.id);
  const anonymous = useAuthStore(s => s.isAnonymous);
  const membership = useOnlineStore(s => s.events[id]?.membership);
  const guestBound = useGuestStore(s => s.bindings.some(b => b.contestId === id));
  return { actorId, anonymous, membership, guestBound };
}

type RoundActionProps = { contest: Contest; onRoundChanged?: () => void };

export function EndRoundAction({ contest, onRoundChanged }: RoundActionProps) {
  const actor = useRoundActor(contest.id);
  if (mayEndRoundEarly(contest, actor)) return <EndAction contest={contest} onRoundChanged={onRoundChanged} />;
  if (mayResumeRound(contest, actor)) return <ResumeAction contest={contest} onRoundChanged={onRoundChanged} />;
  return null;
}

function ResumeAction({ contest, onRoundChanged }: RoundActionProps) {
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const resume = async () => {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    try {
      // A stale press must not reopen a different ending, even if another device closed the round again.
      await useContestStore.getState().resumeRound(contest.id, contest.endedAt);
      onRoundChanged?.();
    } catch (reason) {
      showAlert('Unable to resume round', reason instanceof Error ? reason.message : 'Try again.');
    } finally {
      pending.current = false;
      setBusy(false);
    }
  };
  return <Pressable testID="resume-round" accessibilityRole="button" accessibilityLabel="Resume round"
    accessibilityHint="Open this scorecard for scoring again." disabled={busy} accessibilityState={{ disabled: busy, busy }}
    onPress={resume} style={styles.trigger}>
    <Text accessibilityLiveRegion="polite" style={styles.link}>{busy ? 'Resuming…' : 'Resume round'}</Text>
  </Pressable>;
}

function EndAction({ contest, onRoundChanged }: RoundActionProps) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const pending = useRef(false);

  const confirm = async () => {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setError('');
    try {
      // The store checks current ownership and event kind again, and waits for the authoritative write.
      await useContestStore.getState().endRoundEarly(contest.id);
      setOpen(false);
      onRoundChanged?.();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'The round could not be ended. Try again.');
    } finally {
      pending.current = false;
      setBusy(false);
    }
  };
  const rows = contest.groups.flatMap(group => group.players);
  const auxiliary = [contest.auxiliaryData, ...Object.values(contest.auxiliaryByScope ?? {})];
  const hasScores = rows.some(p => p.scores.some(score => score > 0)) || auxiliary.some(aux =>
    Object.values(aux?.teamCards ?? {}).some(hole => Object.values(hole).some(score => score > 0)));

  return <>
    <Pressable testID="end-round" accessibilityRole="button" accessibilityLabel="End round" style={styles.trigger}
      onPress={() => { setError(''); setOpen(true); }}><Text style={styles.link}>End round</Text></Pressable>
    {open && (
      <FullScreenSheet transparent animationType="fade" visible onRequestClose={() => { if (!pending.current) setOpen(false); }}>
        <View style={styles.scrim}>
          <SheetSurface testID="end-round-sheet" accessibilityViewIsModal style={styles.sheet}>
            <ScrollView bounces={false} contentInsetAdjustmentBehavior="never" style={styles.scroll} contentContainerStyle={styles.content}>
              <Text accessibilityRole="header" style={styles.title}>End this round?</Text>
              <Text style={styles.body}>
                {hasScores ? 'Scoring closes for everyone. Unplayed holes stay blank. You can resume this round later.' : 'No scores have been recorded. Scoring closes for everyone. You can resume this round later.'}
              </Text>
              {!!error && <Text accessibilityRole="alert" accessibilityLiveRegion="polite" style={styles.error}>{error}</Text>}
              <View style={styles.buttons}>
                <Pressable testID="end-round-cancel" accessibilityRole="button" disabled={busy} accessibilityState={{ disabled: busy }}
                  onPress={() => setOpen(false)} style={({ pressed }) => [styles.keep, pressed && styles.keepPressed]}>
                  <Text style={styles.keepLabel}>Keep playing</Text>
                </Pressable>
                <Pressable testID="end-round-confirm" accessibilityRole="button" disabled={busy} accessibilityState={{ disabled: busy, busy }}
                  onPress={confirm} style={({ pressed }) => [styles.end, pressed && styles.endPressed]}>
                  <Text style={styles.endLabel}>{busy ? 'Ending…' : 'End round'}</Text>
                </Pressable>
              </View>
            </ScrollView>
          </SheetSurface>
        </View>
      </FullScreenSheet>
    )}
  </>;
}

const styles = StyleSheet.create({
  trigger: { minHeight: 44, minWidth: 66, paddingHorizontal: 6, justifyContent: 'center', alignItems: 'center', alignSelf: 'flex-end' },
  link: { color: COLORS.primary, fontFamily: FONTS.semibold, fontSize: 15, textDecorationLine: 'underline' },
  scrim: { flex: 1, justifyContent: 'flex-end', backgroundColor: 'rgba(25,29,25,0.38)' },
  sheet: {
    alignSelf: 'stretch', width: '100%', maxHeight: '100%', backgroundColor: COLORS.bg,
    paddingBottom: 24, // SheetSurface adds the device's current bottom safe-area inset.
    borderTopWidth: 0, borderTopLeftRadius: 16, borderTopRightRadius: 16, overflow: 'hidden',
  },
  scroll: { flexGrow: 0, flexShrink: 1 },
  content: { alignSelf: 'center', width: '100%', maxWidth: 520, paddingHorizontal: 20, paddingTop: 24 },
  title: { fontFamily: FONTS.headline, fontSize: 29, lineHeight: 36, letterSpacing: -0.6, color: COLORS.text },
  body: { fontFamily: FONTS.regular, fontSize: 17, lineHeight: 24, color: COLORS.textDim, marginTop: 8 },
  error: { fontFamily: FONTS.semibold, fontSize: 16, lineHeight: 22, color: COLORS.error, marginTop: 12 },
  buttons: { marginTop: 22, gap: 4 },
  keep: { minHeight: 50, paddingHorizontal: 16, paddingVertical: 12, justifyContent: 'center', alignItems: 'center', borderRadius: 8, backgroundColor: COLORS.pine },
  keepPressed: { backgroundColor: COLORS.primary },
  keepLabel: { fontFamily: FONTS.semibold, fontSize: 17, color: COLORS.onPrimary, textAlign: 'center' },
  end: { minHeight: 48, paddingHorizontal: 16, paddingVertical: 10, justifyContent: 'center', alignItems: 'center', borderRadius: 8 },
  endPressed: { backgroundColor: COLORS.surfaceMid },
  endLabel: { fontFamily: FONTS.semibold, fontSize: 17, color: COLORS.error, textAlign: 'center' },
});
