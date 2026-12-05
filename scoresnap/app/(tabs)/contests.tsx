import { ScrollView, StyleSheet, Text, View } from "react-native";
import { useRouter } from "expo-router";
import { ChevronRight, Plus, Trophy } from "lucide-react-native";
import { ALL_GAMES } from "../../src/engine/types";
import { useContestStore, type Contest } from "../../src/stores/contest-store";
import { SafeScreen } from "../../src/ui/SafeScreen";
import { AnimatedPressable } from "../../src/ui/AnimatedPressable";
import { COLORS, FONTS, RADII, TYPOGRAPHY } from "../../src/ui/theme";

function RoundRow({ contest, featured, onPress }: { contest: Contest; featured?: boolean; onPress: () => void }) {
  const count = contest.groups.reduce((sum, group) => sum + group.players.length, 0);
  const games = contest.games.map(id => ALL_GAMES.find(game => game.id === id)?.name ?? id).join(" · ");
  const color = featured ? COLORS.bg : COLORS.text;
  const secondary = featured ? "#D4DECA" : COLORS.textDim;
  return (
    <AnimatedPressable accessibilityLabel={`Open round, ${contest.name}`} onPress={onPress} style={[styles.row, featured && styles.featured]}>
      <View style={styles.details}>
        <Text style={[styles.name, { color }]}>{contest.name}</Text>
        <Text style={[styles.meta, { color: secondary }]}>{contest.course.name} · {count} players{contest.completionReason === "ended_early" ? " · Ended early" : ""}</Text>
        {contest.status === "active" && (
          <Text style={[styles.meta, { color: secondary }]}>{games}{games ? " · " : ""}${contest.betUnit}/unit</Text>
        )}
        {contest.hasTeams && contest.teamAName && contest.teamBName && (
          <Text style={[styles.meta, { color: secondary }]}>{contest.teamAName} vs {contest.teamBName}</Text>
        )}
      </View>
      <ChevronRight size={19} color={color} />
    </AnimatedPressable>
  );
}

export default function ContestsScreen() {
  const router = useRouter();
  const contests = useContestStore(state => state.contests);
  const sorted = [...contests].sort((a, b) => Date.parse(b.endedAt ?? b.createdAt) - Date.parse(a.endedAt ?? a.createdAt));
  const active = sorted.filter(round => round.status === "active");
  const finished = sorted.filter(round => round.status === "completed");

  return (
    <SafeScreen edges={["top"]} style={styles.page}>
      <View style={styles.header}>
        <Text accessibilityRole="header" style={styles.title}>Contests</Text>
        <AnimatedPressable accessibilityLabel="New Contest" onPress={() => router.push("/contest/new")} style={styles.create}>
          <Plus color={COLORS.primary} size={16} />
          <Text style={styles.action}>New Contest</Text>
        </AnimatedPressable>
      </View>
      <ScrollView contentContainerStyle={styles.list}>
        {active.length > 0 && <Text style={styles.section}>Active rounds</Text>}
        {active.map((round, index) => <RoundRow key={round.id} contest={round} featured={index === 0} onPress={() => router.push(`/contest/${round.id}`)} />)}
        {finished.length > 0 && <Text style={styles.section}>Finished rounds</Text>}
        {finished.map(round => <RoundRow key={round.id} contest={round} onPress={() => router.push(`/contest/${round.id}`)} />)}
        {sorted.length === 0 && (
          <View style={styles.empty}>
            <Trophy size={32} color={COLORS.primary} />
            <Text style={styles.name}>No contests yet</Text>
            <Text style={styles.meta}>Start a new contest to keep your group’s score here.</Text>
          </View>
        )}
      </ScrollView>
    </SafeScreen>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1, backgroundColor: COLORS.bg },
  header: { paddingHorizontal: 20, paddingVertical: 12, flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: 12, borderBottomWidth: 1, borderColor: COLORS.outline },
  title: { ...TYPOGRAPHY.display, color: COLORS.pine },
  create: { minHeight: 44, flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: 10, borderWidth: 1, borderColor: COLORS.sheetBorder, borderRadius: RADII.sm },
  action: { fontFamily: FONTS.semibold, color: COLORS.primary, fontSize: 15 },
  list: { paddingHorizontal: 20, paddingBottom: 28 },
  section: { ...TYPOGRAPHY.label, color: COLORS.textDim, marginTop: 24, marginBottom: 8 },
  row: { flexDirection: "row", gap: 12, alignItems: "center", paddingVertical: 14, borderBottomWidth: 1, borderColor: COLORS.outline },
  featured: { padding: 16, borderRadius: RADII.md, borderBottomWidth: 0, backgroundColor: COLORS.pine },
  details: { flex: 1, gap: 3 },
  name: { fontFamily: FONTS.headline, fontSize: 22, color: COLORS.text },
  meta: { fontFamily: FONTS.regular, fontSize: 15, color: COLORS.textDim },
  empty: { alignItems: "flex-start", paddingVertical: 36, gap: 10 },
});
