import { showAlert } from "@/services/platform-alert";
import { SheetSurface, FullScreenSheet, SafeScreen } from "../../src/ui/SafeScreen";
import { GAME_MODE_LIBRARY } from "../../src/engine/game-mode-library";
import { gameRuleDescription } from "../../src/ui/copy";
import { useScanStore } from "../../src/stores/scan-store";
import { canUseGame, defaultRoundGames, showProBadge } from "../../src/services/entitlements";
import { GAME_SHEET_STYLE } from "../../src/ui/gameSheetStyle";
import { CROSS_DEVICE_SHARING_ENABLED } from "../../src/config/features";
import { CLUBHOUSE, ClubhouseHoleArt, useClubhouseHole } from "../../src/ui/ClubhouseHoleHeader";
import { liveRoundCourse } from "../../src/engine/contest-results";
import { localDate } from "../../src/utils/local-date";
import { REAL_AUTH_CONFIGURED } from "../../src/config/auth";
import { useAuthStore } from "../../src/stores/auth-store";
import { useState, useEffect } from "react";
import { View, Text, ScrollView, Pressable, Platform, StyleSheet, useWindowDimensions } from "react-native";
import { useRouter } from "expo-router";
import { useBottomTabBarHeight } from "@react-navigation/bottom-tabs";
import { Camera, ChevronRight, X, Users, Plus, Hash } from "lucide-react-native";
import { LinearGradient } from "expo-linear-gradient";
import { COLORS, FONTS, TYPOGRAPHY, RADII } from "../../src/ui/theme";
import {
  useContestStore,
  getActiveGroups,
  generateId,
  defaultCourse,
  createSampleContest,
} from "../../src/stores/contest-store";
import { ALL_GAMES, isGameImplemented, GameTypeInfo } from "../../src/engine/types";
import { AnimatedPressable } from "../../src/ui/AnimatedPressable";
import type { Contest, ContestGroup } from "../../src/stores/contest-store";
import { useOnboardingStore } from "../../src/stores/onboarding-store";

const SEE_ALL_TOUCH_SIZE = Platform.OS === "android" ? 48 : 44;


function RoundRow({ contest, onOpen, onDelete }: { contest: Contest; onOpen: () => void; onDelete: () => void }) {
  const hole = useClubhouseHole(contest);
  const course = liveRoundCourse(contest);
  const par = course.holes[hole - 1]?.par;
  const players = getActiveGroups(contest).reduce((total, group) => total + group.players.length, 0);
  const modeNames = ALL_GAMES.filter(game => contest.games.includes(game.id)).map(game => game.name);
  const gameSummary = modeNames.slice(0, 2).join(", ") + (modeNames.length > 2 ? ` +${modeNames.length - 2}` : "");
  const finished = contest.status === "completed";
  const status = contest.completionReason === "ended_early" ? "Ended early" : "Completed";
  return (
    <AnimatedPressable accessibilityRole="button" onPress={onOpen} onLongPress={onDelete}
      testID={`home-round-${contest.id}`} style={styles.round}>
      <View style={{ flex: 1, minWidth: 0 }}>
        <Text style={styles.roundTitle}>{contest.name || course.name}</Text>
        {contest.name && <Text style={styles.course}>{course.name}</Text>}
        <Text style={styles.meta}>
          {finished ? `${status} · ${localDate(contest.endedAt ?? contest.createdAt)}` : gameSummary}
          {" · "}{players} players · ${contest.betUnit}/unit
        </Text>
      </View>
      <ClubhouseHoleArt par={par} style={{ width: "28%", maxWidth: 145, height: 74 }} />
      <ChevronRight size={16} color={COLORS.bg} />
    </AnimatedPressable>
  );
}

const styles = StyleSheet.create({
  section: { marginHorizontal: 22, marginBottom: 19 },
  masthead: { flexDirection: "row", alignItems: "center", gap: 12, marginHorizontal: 22, marginTop: 12, marginBottom: 20 },
  rule: { flex: 1, height: 1, backgroundColor: CLUBHOUSE.rule },
  wordmark: { color: COLORS.primary, fontFamily: FONTS.headline, fontSize: 16, letterSpacing: 2.5 },
  headline: { fontFamily: FONTS.headline, color: CLUBHOUSE.deep, fontSize: 37, lineHeight: 39, letterSpacing: -1.65, maxWidth: 290 },
  intro: { marginTop: 8, marginBottom: 15, color: COLORS.textDim, fontFamily: FONTS.regular, fontSize: 15, lineHeight: 20 },
  actions: { flexDirection: "row", gap: 8 },
  action: { flexGrow: 1, flexBasis: 0, minHeight: SEE_ALL_TOUCH_SIZE, flexDirection: "row", alignItems: "center", justifyContent: "center",
    paddingVertical: 10, paddingHorizontal: 6, gap: 6, borderWidth: 1, borderColor: "#A5AD96", borderRadius: 6 },
  newAction: { borderColor: COLORS.primary, backgroundColor: COLORS.primary },
  actionText: { fontFamily: FONTS.semibold, fontSize: 15, color: COLORS.primary, textAlign: "center", flexShrink: 1 },
  eyebrow: { fontFamily: FONTS.semibold, fontSize: 11, letterSpacing: 1.35, color: COLORS.textDim, marginBottom: 7 },
  round: { backgroundColor: CLUBHOUSE.deep, borderRadius: 6, paddingVertical: 12, paddingHorizontal: 15,
    flexDirection: "row", alignItems: "center", minHeight: 96, marginBottom: 5, gap: 5 },
  roundTitle: { fontFamily: FONTS.headline, fontSize: 22, lineHeight: 27, letterSpacing: -.6, color: COLORS.bg },
  course: { fontFamily: FONTS.regular, fontSize: 15, color: "#E4E9D9", marginTop: 2 },
  meta: { fontFamily: FONTS.regular, fontSize: 13, lineHeight: 17, color: "#E4E9D9", marginTop: 7 },
  headingRow: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", borderBottomColor: CLUBHOUSE.deep, borderBottomWidth: 2 },
  heading: { fontFamily: FONTS.headline, fontSize: 24, letterSpacing: -.8, color: CLUBHOUSE.deep },
  mode: { minHeight: SEE_ALL_TOUCH_SIZE, borderBottomWidth: 1, borderColor: CLUBHOUSE.rule, paddingVertical: 9, paddingRight: 3,
    flexDirection: "row", alignItems: "center", gap: 8 },
  modeName: { fontFamily: FONTS.headline, fontSize: 19, lineHeight: 25, letterSpacing: -.5, color: CLUBHOUSE.deep },
  modeDesc: { fontFamily: FONTS.regular, fontSize: 14, lineHeight: 18, color: COLORS.textDim, marginTop: 1 },
});

export default function HomeScreen() {
  const router = useRouter();
  const { fontScale } = useWindowDimensions();
  const bottomTabBarHeight = useBottomTabBarHeight();
  const tier = useScanStore(s => s.tier);
  const storedContests = useContestStore((s) => s.contests);
  const demoMode = process.env.EXPO_PUBLIC_DEMO_MODE === "true";
  // Also hide demo rounds persisted before the explicit isDemo flag existed.
  const contests = storedContests.filter((c) => demoMode || !(c.isDemo || (
    c.name === "Sample Round" && c.course.name === "Pine Valley GC" &&
    c.groups.flatMap((g) => g.players).map((p) => p.name).join(",") === "Mike T.,Dave R.,Chris L.,Jake P."
  )));
  const addContest = useContestStore((s) => s.addContest);
  const deleteContest = useContestStore((s) => s.deleteContest);
  const activeContests = contests.filter((c) => c.status === "active");
  const completedContests = contests.filter((c) => c.status === "completed")
    .sort((a, b) => Date.parse(b.endedAt ?? b.createdAt) - Date.parse(a.endedAt ?? a.createdAt));
  const [showGameLibrary, setShowGameLibrary] = useState(false);
  const [selectedGame, setSelectedGame] = useState<GameTypeInfo | null>(null);
  const hasSeenDemo = useOnboardingStore((s) => s.hasSeenDemo);
  const markDemoSeen = useOnboardingStore((s) => s.markDemoSeen);

  const handleDeleteContest = (contest: Contest) => {
    showAlert(
      "Delete Contest",
      `Are you sure you want to delete "${contest.name || contest.course.name}"? This cannot be undone.`,
      [
        { text: "Cancel", style: "cancel" },
        {
          text: "Delete",
          style: "destructive",
          onPress: () => deleteContest(contest.id),
        },
      ]
    );
  };

  useEffect(() => {
    if (demoMode && !hasSeenDemo) {
      addContest(createSampleContest());
      markDemoSeen();
    }
  }, [demoMode, hasSeenDemo, addContest, markDemoSeen]);

  const handleQuickStart = () => {
    if (REAL_AUTH_CONFIGURED && (useAuthStore.getState().isAnonymous || !useAuthStore.getState().session)) { router.push("/auth/sign-in"); return; }
    const dayName = new Date().toLocaleDateString("en-US", { weekday: "long" });
    const course = defaultCourse("Quick Round");
    const players = [
      { id: generateId(), name: "Player 1", handicap: 15, team: null, scores: new Array(18).fill(0) },
      { id: generateId(), name: "Player 2", handicap: 18, team: null, scores: new Array(18).fill(0) },
      { id: generateId(), name: "Player 3", handicap: 12, team: null, scores: new Array(18).fill(0) },
      { id: generateId(), name: "Player 4", handicap: 20, team: null, scores: new Array(18).fill(0) },
    ];
    const group: ContestGroup = {
      id: generateId(),
      name: "Group 1",
      players,
    };
    const contest: Contest = {
      id: generateId(),
      name: `${dayName} Quick Round`,
      course,
      status: "active",
      betUnit: 5,
      hasTeams: false,
      groups: [group],
      games: defaultRoundGames(tier),
      createdAt: new Date().toISOString(),
    };
    addContest(contest);
    router.push(`/contest/${contest.id}`);
  };



  return (
    <SafeScreen style={{ flex: 1, backgroundColor: COLORS.bg }} edges={["top"]}>
      <ScrollView
        testID="home-scroll"
        style={{ flex: 1, marginBottom: bottomTabBarHeight }}
        contentContainerStyle={{ paddingBottom: 20 }}
        showsVerticalScrollIndicator={false}
      >
        <View style={styles.masthead}>
          <View style={styles.rule} />
          <Text style={styles.wordmark}>SNAPSCORE</Text>
          <View style={styles.rule} />
        </View>
        <View style={styles.section}>
          <Text accessibilityRole="header" style={styles.headline}>Build contests. Settle up.</Text>
          <Text style={styles.intro}>Add your group, pick your games, and see who owes what. Scan a card if you've got one.</Text>
          <View style={[styles.actions, fontScale > 1.3 && { flexDirection: "column" }]}>
            <AnimatedPressable testID="home-new-contest" accessibilityRole="button" accessibilityLabel="New Contest"
              onPress={() => router.push("/contest/new")} style={[styles.action, styles.newAction]}>
              <Plus size={17} color={COLORS.onPrimary} />
              <Text style={[styles.actionText, { color: COLORS.onPrimary }]}>New Contest</Text>
            </AnimatedPressable>
            <AnimatedPressable testID="home-scan" accessibilityRole="button" accessibilityLabel="Scan Scorecard"
              onPress={() => router.push("/scan")} style={styles.action}>
              <Camera size={16} color={COLORS.primary} />
              <Text style={styles.actionText}>Scan Scorecard</Text>
            </AnimatedPressable>
          </View>
          {CROSS_DEVICE_SHARING_ENABLED && (
            <AnimatedPressable testID="home-join-code" accessibilityRole="button" accessibilityLabel="Join with code"
              onPress={() => router.push("/join/enter")} style={[styles.action, { flexBasis: "auto", alignSelf: "flex-start", marginTop: 5, borderWidth: 0 }]}>
              <Hash size={16} color={COLORS.primary} />
              <Text style={styles.actionText}>Join with code</Text>
            </AnimatedPressable>
          )}
        </View>
        {activeContests.length > 0 && (
          <View style={styles.section}>
            <Text accessibilityRole="header" style={styles.eyebrow}>YOUR ACTIVE GAMES</Text>
            {activeContests.map(contest => <RoundRow key={contest.id} contest={contest}
              onOpen={() => router.push(`/contest/${contest.id}`)} onDelete={() => handleDeleteContest(contest)} />)}
          </View>
        )}
        {completedContests.length > 0 && (
          <View style={styles.section}>
            <Text accessibilityRole="header" style={styles.eyebrow}>FINISHED ROUNDS</Text>
            {completedContests.slice(0, 3).map(contest => <RoundRow key={contest.id} contest={contest}
              onOpen={() => router.push(`/contest/${contest.id}`)} onDelete={() => handleDeleteContest(contest)} />)}
          </View>
        )}
        {/* ── No rounds yet ── */}
        {activeContests.length === 0 && completedContests.length === 0 && (
          <View testID="home-rounds-empty" accessible style={{ paddingHorizontal: 20, marginBottom: 20 }}>
            <Text style={{ ...TYPOGRAPHY.label, color: COLORS.textDim, marginBottom: 12 }}>
              YOUR ROUNDS
            </Text>
            <View
              style={{
                borderRadius: 16,
                borderWidth: 1,
                borderColor: COLORS.border,
                paddingVertical: 20,
                paddingHorizontal: 16,
              }}
            >
              <Text style={{ fontFamily: FONTS.bold, fontSize: 14, color: COLORS.text, marginBottom: 4 }}>
                No rounds yet
              </Text>
              <Text style={{ fontFamily: FONTS.regular, fontSize: 13, color: COLORS.textDim, lineHeight: 19 }}>
                Rounds you start show up here, and stay after you settle up.
              </Text>
            </View>
          </View>
        )}
        <View style={styles.section}>
          <View style={styles.headingRow}>
            <Text accessibilityRole="header" style={styles.heading}>Game modes</Text>
            <Pressable onPress={() => setShowGameLibrary(true)} accessibilityRole="button" accessibilityLabel="See all game modes"
              testID="home-see-all-modes" style={{ minHeight: SEE_ALL_TOUCH_SIZE, minWidth: SEE_ALL_TOUCH_SIZE, justifyContent: "center", alignItems: "center" }}>
              <Text style={[styles.actionText, { textDecorationLine: "underline" }]}>See All</Text>
            </Pressable>
          </View>
          {ALL_GAMES.map(game => (
            <Pressable key={game.id} testID={`home-mode-${game.id}`} accessibilityRole="button" accessibilityLabel={game.name}
              accessibilityHint={game.desc} onPress={() => setSelectedGame(game)} style={styles.mode}>
              <View style={{ flex: 1 }}>
                <Text style={styles.modeName}>{game.name}</Text>
                <Text style={styles.modeDesc}>{game.desc}</Text>
              </View>
              {!isGameImplemented(game.id) && <Text style={styles.modeDesc}>Soon</Text>}
              <ChevronRight size={16} color={COLORS.primary} />
            </Pressable>
          ))}
        </View>
      </ScrollView>

      <FullScreenSheet visible={showGameLibrary} animationType="slide" onRequestClose={() => setShowGameLibrary(false)}>
        <View style={{ flex: 1, backgroundColor: COLORS.bg }}>
          <View style={{ paddingHorizontal: 20, flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
            <Text accessibilityRole="header" style={{ fontFamily: FONTS.semibold, fontSize: 24, color: COLORS.text }}>50+ game modes</Text>
            <Pressable accessibilityRole="button" accessibilityLabel="Close game mode library" onPress={() => setShowGameLibrary(false)} style={{ minWidth: 44, minHeight: 44, alignItems: "center", justifyContent: "center" }}>
              <X size={24} color={COLORS.text} />
            </Pressable>
          </View>
          <ScrollView style={{ flex: 1, minHeight: 0 }} contentContainerStyle={{ padding: 20 }}>
            {GAME_MODE_LIBRARY.map(mode => {
              const content = <View style={{flex: 1}}>
                <Text style={styles.modeName}>{mode.name}</Text>
                <Text style={styles.modeDesc}>{gameRuleDescription(mode)}</Text>
              </View>;
              const style = styles.mode;
              return mode.game ? (
                <Pressable key={mode.id} testID={`game-mode-row-${mode.id}`} accessibilityRole="button" accessibilityLabel={mode.name} style={style} onPress={() => {
                  setShowGameLibrary(false);
                  setSelectedGame(mode.game!);
                }}>{content}<ChevronRight size={16} color={COLORS.primary} /></Pressable>
              ) : <View key={mode.id} testID={`game-mode-row-${mode.id}`} style={style}>{content}</View>;
            })}
          </ScrollView>
        </View>
      </FullScreenSheet>

      {/* ── Game Info Modal ── */}
      <FullScreenSheet
        visible={selectedGame !== null}
        animationType="slide"
        transparent
        onRequestClose={() => setSelectedGame(null)}
      >
        <View style={{ flex: 1, justifyContent: "flex-end" }}>
          <Pressable
            testID="game-info-scrim"
            style={{ position: "absolute", top: 0, bottom: 0, left: 0, right: 0, backgroundColor: COLORS.sheetScrim }}
            onPress={() => setSelectedGame(null)}
          />
          {selectedGame && (
            <SheetSurface
              testID="game-info-sheet"
              style={[GAME_SHEET_STYLE, {
                paddingHorizontal: 24,
                paddingTop: 20,
                paddingBottom: 40,
                maxHeight: "75%",
              }]}
            >
              {/* Handle bar */}
              <View
                style={{
                  width: 40,
                  height: 4,
                  borderRadius: 2,
                  backgroundColor: COLORS.surfaceHighest,
                  alignSelf: "center",
                  marginBottom: 20,
                }}
              />

              {/* Header */}
              <View
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 12,
                  marginBottom: 16,
                }}
              >
                <View style={{ flex: 1 }}>
                  <View
                    style={{
                      flexDirection: "row",
                      alignItems: "center",
                      gap: 8,
                    }}
                  >
                    <Text
                      style={{
                        fontFamily: FONTS.headline,
                        fontSize: 20,
                        color: COLORS.text,
                      }}
                    >
                      {selectedGame.name}
                    </Text>
                    {!isGameImplemented(selectedGame.id) ? (
                      <View
                        style={{
                          backgroundColor: COLORS.secondary + "22",
                          borderRadius: 6,
                          paddingHorizontal: 6,
                          paddingVertical: 2,
                        }}
                      >
                        <Text
                          style={{
                            fontFamily: FONTS.bold,
                            color: COLORS.secondary,
                            fontSize: 9,
                          }}
                        >
                          COMING SOON
                        </Text>
                      </View>
                    ) : showProBadge(selectedGame.id) ? (
                      <View
                        style={{
                          backgroundColor: COLORS.gold + "22",
                          borderRadius: 6,
                          paddingHorizontal: 6,
                          paddingVertical: 2,
                        }}
                      >
                        <Text
                          style={{
                            fontFamily: FONTS.bold,
                            color: COLORS.gold,
                            fontSize: 9,
                          }}
                        >
                          PRO
                        </Text>
                      </View>
                    ) : null}
                  </View>
                  <Text
                    style={{
                      fontFamily: FONTS.regular,
                      color: COLORS.textDim,
                      fontSize: 13,
                      marginTop: 2,
                    }}
                  >
                    {selectedGame.desc}
                  </Text>
                </View>
                <Pressable
                  testID="game-info-close" accessibilityRole="button" accessibilityLabel="Close game details"
                  onPress={() => setSelectedGame(null)}
                  style={{ minWidth: 44, minHeight: 44, alignItems: "center", justifyContent: "center" }}
                >
                  <X size={20} color={COLORS.textDim} />
                </Pressable>
              </View>

              {/* Player Count Badge */}
              <View
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 8,
                  backgroundColor: COLORS.bg,
                  borderRadius: RADII.md,
                  padding: 12,
                  marginBottom: 16,
                }}
              >
                <Users size={18} color={COLORS.primary} />
                <Text
                  style={{
                    fontFamily: FONTS.semibold,
                    color: COLORS.text,
                    fontSize: 14,
                  }}
                >
                  {selectedGame.minPlayers === selectedGame.maxPlayers
                    ? `${selectedGame.minPlayers} players`
                    : `${selectedGame.minPlayers}--${selectedGame.maxPlayers} players`}
                </Text>
                <View
                  style={{
                    marginLeft: "auto",
                    backgroundColor: COLORS.secondaryContainer,
                    borderRadius: 6,
                    paddingHorizontal: 8,
                    paddingVertical: 3,
                  }}
                >
                  <Text
                    style={{
                      fontFamily: FONTS.bold,
                      color: COLORS.secondary,
                      fontSize: 11,
                    }}
                  >
                    {selectedGame.category}
                  </Text>
                </View>
              </View>

              {/* Rules */}
              <ScrollView
                style={{ maxHeight: 200 }}
                showsVerticalScrollIndicator={false}
              >
                <Text
                  style={{
                    ...TYPOGRAPHY.label,
                    color: COLORS.textDim,
                    marginBottom: 6,
                  }}
                >
                  How to Play
                </Text>
                <Text
                  style={{
                    fontFamily: FONTS.regular,
                    color: COLORS.text,
                    fontSize: 14,
                    lineHeight: 22,
                  }}
                >
                  {selectedGame.rules}
                </Text>
              </ScrollView>

              {/* Add to Contest CTA */}
              {isGameImplemented(selectedGame.id) ? (
                <AnimatedPressable
                  onPress={() => {
                    setSelectedGame(null);
                    if (!canUseGame(selectedGame.id, tier)) { router.push("/paywall"); return; }
                    router.push("/contest/new");
                  }}
                  style={{
                    borderRadius: 14,
                    overflow: "hidden",
                    marginTop: 20,
                  }}
                >
                  <LinearGradient
                    colors={[COLORS.primary, COLORS.primaryContainer]}
                    start={{ x: 0, y: 0 }}
                    end={{ x: 1, y: 1 }}
                    style={{
                      borderRadius: 14,
                      paddingVertical: 14,
                      alignItems: "center",
                    }}
                  >
                    <Text
                      style={{
                        fontFamily: FONTS.semibold,
                        color: COLORS.onPrimary,
                        fontSize: 15,
                      }}
                    >
                      {!canUseGame(selectedGame.id, tier) ? "Try Pro with" : "Play"} {selectedGame.name}
                    </Text>
                  </LinearGradient>
                </AnimatedPressable>
              ) : (
                <View
                  style={{
                    borderRadius: 14,
                    paddingVertical: 14,
                    alignItems: "center",
                    marginTop: 20,
                    backgroundColor: COLORS.surfaceHighest,
                  }}
                >
                  <Text
                    style={{
                      fontFamily: FONTS.semibold,
                      color: COLORS.textDim,
                      fontSize: 15,
                    }}
                  >
                    Coming Soon
                  </Text>
                </View>
              )}
            </SheetSurface>
          )}
        </View>
      </FullScreenSheet>
    </SafeScreen>
  );
}
