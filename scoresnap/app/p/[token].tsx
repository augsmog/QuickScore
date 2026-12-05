import { useCallback, useEffect, useState } from 'react';
import { AppState, Pressable, StyleSheet, Text, View } from 'react-native';
import { useLocalSearchParams } from 'expo-router';
import Head from 'expo-router/head';
import { supabase } from '../../src/db/supabase';
import { client, onlineEnabled, remoteIdentity } from '../../src/services/cross-device';
import { guestSessionMessage, playerLinkApi, validPlayerToken, type LinkRoster } from '../../src/services/player-link';
import { GuestGroupCard } from '../../src/ui/GuestGroupCard';
import { GuestPage, guestStyles } from '../../src/ui/GuestPage';
import { COLORS, FONTS } from '../../src/ui/theme';

const api = playerLinkApi((name, args) => supabase.rpc(name, args) as unknown as Promise<{ data: any; error: any }>);

/** Player link: a guest with no account picks who they are and keeps their group's card. */
export default function PlayerLink() {
  const { token } = useLocalSearchParams<{ token: string }>();
  const [roster, setRoster] = useState<LinkRoster | null>(null);
  const [player, setPlayer] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const open = useCallback(async () => {
    setError(''); setRoster(null); setPlayer(null);
    try {
      if (!onlineEnabled) throw Error('Web scoring is not available right now.');
      if (!validPlayerToken(token)) throw Error('This link is not complete. Ask the organizer to send it again.');
      // A guest session, created without an account. The link, not the session, grants access.
      await remoteIdentity();
      const found = await api.roster(token);
      setRoster(found);
      if (found.me) { await client.discover(); setPlayer(found.me); }
    } catch (e) { setError(guestSessionMessage(e)); }
  }, [token]);
  useEffect(() => { void open(); }, [open]);

  // Guests who haven't picked a player yet have no membership subscription.
  // Keep this open link usable when the organizer pauses or resumes the round.
  const picking = !!roster && !player;
  useEffect(() => {
    if (!picking) return;
    let mounted = true, fetching = false;
    async function refresh() {
      if (fetching || AppState.currentState === 'background') return;
      fetching = true;
      try {
        const found = await api.roster(token);
        if (mounted) setRoster(found);
      } catch (e) {
        if (mounted && (e as { code?: string }).code === '22023') { setRoster(null); setError(guestSessionMessage(e)); }
      } finally { fetching = false; }
    }
    const timer = setInterval(refresh, 30000);
    const visibility = AppState.addEventListener('change', state => { if (state === 'active') void refresh(); });
    return () => { mounted = false; clearInterval(timer); visibility.remove(); };
  }, [token, picking]);

  async function pick(playerId: string) {
    setBusy(true); setError('');
    try {
      await api.join(token, playerId);
      await client.discover();
      setPlayer(playerId);
    } catch (e) { setError((e as Error).message); }
    finally { setBusy(false); }
  }
  const gone = useCallback((message: string) => { setPlayer(null); setRoster(null); setError(message); }, []);
  const name = roster?.rounds.flatMap(r => r.groups).flatMap(g => g.players).find(p => p.id === player)?.displayName;

  return <GuestPage>
    <Head><title>Keep score · SnapScore</title><meta name="referrer" content="no-referrer" /><meta name="robots" content="noindex,nofollow" /></Head>
    <Text accessibilityRole="header" style={guestStyles.title}>{roster?.name ?? 'Keep score'}</Text>
    {!!error && <View style={{ gap: 12 }}>
      <Text testID="guest-error" accessibilityRole="alert" style={guestStyles.error}>{error}</Text>
      <Pressable accessibilityRole="button" onPress={() => void open()} style={guestStyles.button}><Text style={guestStyles.buttonText}>Try again</Text></Pressable>
    </View>}
    {!roster && !error && <Text style={guestStyles.note}>Opening the round…</Text>}

    {roster && !player && !error && <View style={{ gap: 12 }}>
      {!roster.open && <Text style={guestStyles.note}>This round is finished or paused, so scores can no longer be entered.</Text>}
      {roster.open && <>
        <Text style={styles.lead}>Who are you?</Text>
        <Text style={guestStyles.note}>You will keep the card for your whole group. No account needed.</Text>
        {roster.rounds[0]?.groups.map(group => <View key={group.id} style={{ gap: 8 }}>
          <Text style={styles.group}>{group.name}</Text>
          {group.players.map(p => <Pressable key={p.id} testID={`guest-pick-${p.displayName}`} accessibilityRole="button" disabled={busy} onPress={() => void pick(p.id)} style={[styles.pick, busy && { opacity: 0.5 }]}>
            <Text numberOfLines={1} style={styles.pickText}>{p.displayName}</Text>
          </Pressable>)}
        </View>)}
        {!roster.rounds[0]?.groups.some(g => g.players.length) && <Text style={guestStyles.note}>No players are in a group yet. Ask the organizer.</Text>}
      </>}
    </View>}

    {roster && player && <View style={{ gap: 12 }}>
      <View style={styles.identity}>
        <Text testID="guest-identity" numberOfLines={1} style={[guestStyles.note, { flex: 1 }]}>Scoring as {name ?? 'your group'}</Text>
        <Pressable accessibilityRole="button" onPress={() => setPlayer(null)} style={{ minHeight: 44, justifyContent: 'center' }}><Text style={styles.link}>Not you?</Text></Pressable>
      </View>
      <GuestGroupCard contestId={roster.contest_id} playerId={player} onGone={gone} />
    </View>}

    <Text style={guestStyles.nudge}>Set up your own games and settle up in the SnapScore app.</Text>
  </GuestPage>;
}

const styles = StyleSheet.create({
  lead: { fontFamily: FONTS.display, fontSize: 28, color: COLORS.text },
  group: { fontFamily: FONTS.displaySC, fontSize: 14, letterSpacing: 2, color: COLORS.textDim, marginTop: 8 },
  pick: { minHeight: 56, justifyContent: 'center', paddingHorizontal: 18, borderRadius: 8, backgroundColor: COLORS.surface, borderWidth: 1, borderColor: COLORS.sheetBorder },
  pickText: { fontFamily: FONTS.semibold, fontSize: 19, color: COLORS.text },
  identity: { flexDirection: 'row', alignItems: 'center', gap: 12, borderBottomWidth: 1, borderBottomColor: COLORS.sheetBorder },
  link: { fontFamily: FONTS.semibold, fontSize: 16, color: COLORS.primary },
});
