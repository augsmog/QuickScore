import { useRef, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { FullScreenSheet, SheetSurface } from './SafeScreen';
import { mayEndRoundEarly } from '../services/round-lifecycle';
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

export function EndRoundAction({ contest, onEnded }: { contest: Contest; onEnded?: () => void }) {
  const actor = useRoundActor(contest.id);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const pending = useRef(false);
  if (!mayEndRoundEarly(contest, actor)) return null;

  const confirm = async () => {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setError('');
    try {
      // The store checks current ownership and event kind again, and waits for the authoritative write.
      await useContestStore.getState().endRoundEarly(contest.id);
      setOpen(false);
      onEnded?.();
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
    {open && <FullScreenSheet transparent animationType="fade" visible onRequestClose={() => { if (!pending.current) setOpen(false); }}>
      <View style={styles.scrim}>
        <SheetSurface accessibilityViewIsModal style={styles.sheet}>
          <Text accessibilityRole="header" style={styles.title}>End this round?</Text>
          <Text style={styles.body}>Scoring will close for everyone. {hasScores ? 'Recorded scores stay on the card and unplayed holes stay blank.' : 'No scores have been recorded.'}</Text>
          {!!error && <Text accessibilityRole="alert" style={styles.error}>{error}</Text>}
          <View style={styles.buttons}>
            <Pressable testID="end-round-cancel" accessibilityRole="button" disabled={busy} onPress={() => setOpen(false)} style={styles.cancel}><Text style={styles.cancelLabel}>Keep playing</Text></Pressable>
            <Pressable testID="end-round-confirm" accessibilityRole="button" disabled={busy} accessibilityState={{ disabled: busy, busy }} onPress={confirm} style={styles.confirm}><Text style={styles.confirmLabel}>{busy ? 'Ending…' : 'End round'}</Text></Pressable>
          </View>
        </SheetSurface>
      </View>
    </FullScreenSheet>}
  </>;
}
const styles = StyleSheet.create({
  trigger: { minHeight: 44, minWidth: 66, paddingHorizontal: 6, justifyContent: 'center', alignItems: 'center', alignSelf: 'flex-end' },
  link: { color: COLORS.primary, fontFamily: FONTS.semibold, fontSize: 15, textDecorationLine: 'underline' },
  scrim: { flex: 1, justifyContent: 'flex-end', backgroundColor: 'rgba(14,48,36,0.62)' },
  sheet: { padding: 22, backgroundColor: COLORS.bg, borderTopWidth: 3, borderTopColor: COLORS.primary, borderTopLeftRadius: 12, borderTopRightRadius: 12, width: '100%', maxWidth: 540, alignSelf: 'center' },
  title: { fontFamily: FONTS.headline, fontSize: 28, letterSpacing: -0.8, color: COLORS.text },
  body: { fontFamily: FONTS.regular, fontSize: 16, lineHeight: 23, color: COLORS.textDim, marginTop: 9 },
  error: { color: COLORS.error, marginTop: 10, fontFamily: FONTS.semibold },
  buttons: { flexDirection: 'row', gap: 10, marginTop: 18, paddingTop: 15, borderTopWidth: 1, borderTopColor: COLORS.outline },
  cancel: { minHeight: 48, flex: 1, alignItems: 'center', justifyContent: 'center', borderColor: '#96A28D', borderWidth: 1, borderRadius: 7 },
  confirm: { minHeight: 48, flex: 1.4, alignItems: 'center', justifyContent: 'center', backgroundColor: COLORS.primary, borderRadius: 7 },
  cancelLabel: { color: COLORS.primary, fontFamily: FONTS.semibold },
  confirmLabel: { color: COLORS.onPrimary, fontFamily: FONTS.semibold },
});
