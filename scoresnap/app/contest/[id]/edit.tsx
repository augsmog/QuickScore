import { showAlert } from "@/services/platform-alert";
import { SafeScreen } from "../../../src/ui/SafeScreen";
import { useScanStore } from "../../../src/stores/scan-store";
import { canUseGame, canHostTournament, tdEnabled, tournamentControlsEnabled } from "../../../src/services/entitlements";
import { useState, useMemo } from "react";
import {
  Alert,
  View,
  Text,
  ScrollView,
  TextInput,
  KeyboardAvoidingView,
  Platform,
} from "react-native";
import { useLocalSearchParams, useRouter } from "expo-router";
import { contestBackHref } from "../../../src/ui/contest-back";
import { Plus, Minus, X, Check } from "lucide-react-native";
import * as Haptics from "expo-haptics";
import { COLORS, RADII, FONTS } from "../../../src/ui/theme";
import { AnimatedPressable } from "../../../src/ui/AnimatedPressable";
import {
  useContestStore,
  generateId,
} from "../../../src/stores/contest-store";
import { ALL_GAMES, GameType, isGameImplemented } from "../../../src/engine/types";

const BET_UNITS = [1, 2, 5, 10, 20];

export default function EditContestScreen() {
  const { id, from } = useLocalSearchParams<{ id: string; from?: string }>();
  const router = useRouter();
  const tier = useScanStore(s => s.tier);
  const contest = useContestStore((s) =>
    s.contests.find((c) => c.id === id)
  );
  const updateContest = useContestStore((s) => s.updateContest);

  // Initialize local state from contest
  const initialPlayers = useMemo(() => {
    if (!contest) return [];
    return contest.groups.flatMap((g) =>
      g.players.map((p) => ({
        id: p.id,
        name: p.name,
        handicap: String(p.handicap),
        groupId: g.id,
      }))
    );
  }, [contest?.id]);

  const [players, setPlayers] = useState(initialPlayers);
  const [groups, setGroups] = useState(contest?.groups ?? []);
  const [enabledGames, setEnabledGames] = useState<GameType[]>(
    contest?.games ?? []
  );
  const [betUnit, setBetUnit] = useState(contest?.betUnit ?? 5);

  if (!contest) {
    return (
      <SafeScreen
        style={{ flex: 1, backgroundColor: COLORS.bg }}
        edges={["top"]}
      >
        <View
          style={{
            flex: 1,
            alignItems: "center",
            justifyContent: "center",
          }}
        >
          <Text style={{ color: COLORS.textDim, fontSize: 16 }}>
            Contest not found.
          </Text>
        </View>
      </SafeScreen>
    );
  }

  if (contest.completionReason === "ended_early") {
    return <SafeScreen style={{ flex: 1, backgroundColor: COLORS.bg, padding: 24, justifyContent: "center", gap: 15 }}>
      <Text accessibilityRole="header" style={{ fontFamily: FONTS.headline, fontSize: 27, color: COLORS.text }}>Round ended</Text>
      <Text style={{ fontFamily: FONTS.regular, fontSize: 16, color: COLORS.textDim }}>The recorded scorecard is read-only.</Text>
      <AnimatedPressable testID="round-child-back" accessibilityRole="button" accessibilityLabel="Back to contest"
        onPress={() => router.replace(contestBackHref(id!, from) as any)}
        style={{ minHeight: 48, paddingHorizontal: 18, alignSelf: "flex-start", justifyContent: "center", borderRadius: 8, backgroundColor: COLORS.primary }}>
        <Text style={{ fontFamily: FONTS.semibold, color: COLORS.onPrimary }}>Back to contest</Text>
      </AnimatedPressable>
    </SafeScreen>;
  }

  // --- Player helpers ---

  const addPlayer = () => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    const firstGroupId = contest.groups[0]?.id ?? "default";
    setPlayers((prev) => [
      ...prev,
      { id: generateId(), name: "", handicap: "0", groupId: firstGroupId },
    ]);
  };

  const removePlayer = (playerId: string) => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    setPlayers((prev) => prev.filter((p) => p.id !== playerId));
  };

  const updatePlayer = (
    playerId: string,
    field: "name" | "handicap",
    value: string
  ) => {
    setPlayers((prev) =>
      prev.map((p) => (p.id === playerId ? { ...p, [field]: value } : p))
    );
  };

  // --- Game toggle ---

  const toggleGame = (gameId: GameType) => {
    if (!contest.games.includes(gameId) && !isGameImplemented(gameId)) return;
    if (!enabledGames.includes(gameId) && !canUseGame(gameId, tier)) { router.push("/paywall"); return; }
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    setEnabledGames((prev) =>
      prev.includes(gameId)
        ? prev.filter((g) => g !== gameId)
        : [...prev, gameId]
    );
  };

  const addGroup = () => {
    if (!canHostTournament({numGroups: groups.length + 1}, tier)) { if (tdEnabled()) router.push("/paywall?tier=td"); return; }
    const groupId = generateId();
    setGroups([...groups, {id: groupId, name: `Group ${groups.length + 1}`, players: []}]);
    setPlayers(prev => [...prev, ...[1,2].map(() => ({id: generateId(), name: "", handicap: "0", groupId}))]);
  };

  // --- Save ---

  const handleSave = () => {
    Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);

    // Rebuild groups with updated players
    const updatedGroups = groups.map((group) => ({
      ...group,
      players: players
        .filter((p) => p.groupId === group.id)
        .map((p) => {
          const existing = group.players.find((ep) => ep.id === p.id);
          return {
            id: p.id,
            name: p.name || "Player",
            handicap: parseInt(p.handicap, 10) || 0,
            team: existing?.team ?? null,
            scores: existing?.scores ?? new Array(contest.course.holes.length).fill(0),
          };
        }),
    }));

    if (groups.length > contest.groups.length && !canHostTournament({...contest, groups: updatedGroups}, tier)) { if (tdEnabled()) router.push("/paywall?tier=td"); return; }
    if (enabledGames.some(g => !contest.games.includes(g) && !canUseGame(g, tier))) { router.push("/paywall"); return; }
    try { updateContest(id!, {
      groups: updatedGroups,
      games: enabledGames,
      betUnit,
    }); } catch(error){showAlert("Review contest changes",String(error));return;}

    router.replace(contestBackHref(id!, from) as any);
  };

  // Saved premium games remain readable; only adding a game requires Pro.
  const contestGameInfos = ALL_GAMES.filter(g => isGameImplemented(g.id) || contest.games.includes(g.id));

  return (
    <SafeScreen
      style={{ flex: 1, backgroundColor: COLORS.bg }}
      edges={["top", "bottom"]}
    >
      <KeyboardAvoidingView
        style={{ flex: 1 }}
        behavior={Platform.OS === "ios" ? "padding" : undefined}
      >
        <View style={{ backgroundColor: COLORS.pine, flexDirection: "row", alignItems: "center", paddingHorizontal: 12, paddingVertical: 5, gap: 10 }}>
          <AnimatedPressable testID="round-child-back" accessibilityRole="button" accessibilityLabel="Back to contest"
            onPress={() => router.replace(contestBackHref(id!, from) as any)}
            style={{ minWidth: 44, minHeight: 44, alignItems: "center", justifyContent: "center" }}>
            <X size={22} color={COLORS.bg} />
          </AnimatedPressable>
          <Text accessibilityRole="header" style={{ flex: 1, color: COLORS.bg, fontFamily: FONTS.headline, fontSize: 23 }}>Edit Contest</Text>
        </View>

        <ScrollView
          style={{ flex: 1 }}
          contentContainerStyle={{ padding: 20, paddingBottom: 120 }}
          showsVerticalScrollIndicator={false}
          keyboardShouldPersistTaps="handled"
        >
          {/* ── Players Section ── */}
          <Text
            style={{
              color: COLORS.accent,
              fontSize: 12,
              fontWeight: "700",
              textTransform: "uppercase",
              letterSpacing: 0.8,
              marginBottom: 12,
            }}
          >
            Players
          </Text>

          {players.map((player, idx) => (
            <View
              key={player.id}
              style={{
                flexDirection: "row",
                alignItems: "center",
                gap: 10,
                marginBottom: 10,
                backgroundColor: COLORS.card,
                borderRadius: RADII.md,
                padding: 12,
                borderColor: COLORS.border,
                borderWidth: 1,
              }}
            >
              <View style={{ flex: 1 }}>
                <TextInput
                  accessibilityLabel={`Player name, ${groups.find(g => g.id === player.groupId)?.name ?? "Group"}`}
                value={player.name}
                  onChangeText={(t) => updatePlayer(player.id, "name", t)}
                  placeholder={`Player ${idx + 1}`}
                  placeholderTextColor={COLORS.textDim}
                  style={{
                    color: COLORS.text,
                    fontSize: 15,
                    fontWeight: "600",
                    paddingVertical: 0,
                  }}
                />
              </View>

              <View
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  backgroundColor: COLORS.bg,
                  borderRadius: RADII.sm,
                  paddingHorizontal: 10,
                  paddingVertical: 6,
                  gap: 4,
                }}
              >
                <Text
                  style={{
                    color: COLORS.textDim,
                    fontSize: 12,
                    fontWeight: "600",
                  }}
                >
                  HCP
                </Text>
                <TextInput
                  value={player.handicap}
                  onChangeText={(t) =>
                    updatePlayer(player.id, "handicap", t.replace(/[^0-9-]/g, ""))
                  }
                  keyboardType="number-pad"
                  style={{
                    color: COLORS.text,
                    fontSize: 14,
                    fontWeight: "700",
                    width: 36,
                    textAlign: "center",
                    paddingVertical: 0,
                  }}
                />
              </View>

              {players.length > 2 && (
                <AnimatedPressable
                  onPress={() => removePlayer(player.id)}
                  style={{
                    padding: 6,
                    borderRadius: RADII.sm,
                    backgroundColor: COLORS.danger + "22",
                  }}
                >
                  <Minus size={16} color={COLORS.danger} />
                </AnimatedPressable>
              )}
            </View>
          ))}

          <AnimatedPressable
            onPress={addPlayer}
            style={{
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "center",
              gap: 8,
              paddingVertical: 12,
              borderRadius: RADII.md,
              borderWidth: 1,
              borderColor: COLORS.accent + "44",
              borderStyle: "dashed",
              marginBottom: 28,
            }}
          >
            <Plus size={16} color={COLORS.accent} />
            <Text
              style={{
                color: COLORS.accent,
                fontSize: 14,
                fontWeight: "600",
              }}
            >
              Add Player
            </Text>
          </AnimatedPressable>

          {tournamentControlsEnabled(tier) && (
            <AnimatedPressable onPress={addGroup} style={{paddingVertical:12}}>
              <Text style={{color:COLORS.accent}}>{tier !== "td" ? "🔒 " : ""}Add Group (Tournament Director)</Text>
            </AnimatedPressable>
          )}
          {/* ── Games Section ── */}
          <Text
            style={{
              color: COLORS.accent,
              fontSize: 12,
              fontWeight: "700",
              textTransform: "uppercase",
              letterSpacing: 0.8,
              marginBottom: 12,
            }}
          >
            Games
          </Text>

          {contestGameInfos.map((game) => {
            const isEnabled = enabledGames.includes(game.id);
            return (
              <AnimatedPressable
                key={game.id}
                onPress={() => toggleGame(game.id)}
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 12,
                  padding: 14,
                  borderRadius: RADII.md,
                  backgroundColor: COLORS.card,
                  borderColor: isEnabled
                    ? COLORS.accent + "44"
                    : COLORS.border,
                  borderWidth: 1,
                  marginBottom: 8,
                }}
              >
                <View style={{ flex: 1 }}>
                  <Text
                    style={{
                      color: isEnabled ? COLORS.text : COLORS.textDim,
                      fontSize: 15,
                      fontWeight: "600",
                    }}
                  >
                    {!canUseGame(game.id, tier) ? "🔒 " : ""}{game.name}
                  </Text>
                  <Text
                    style={{
                      color: COLORS.textDim,
                      fontSize: 12,
                      marginTop: 2,
                    }}
                    numberOfLines={1}
                  >
                    {game.desc}
                  </Text>
                </View>
                <View
                  style={{
                    width: 26,
                    height: 26,
                    borderRadius: 13,
                    alignItems: "center",
                    justifyContent: "center",
                    backgroundColor: isEnabled
                      ? COLORS.accent
                      : COLORS.bg,
                    borderColor: isEnabled
                      ? COLORS.accent
                      : COLORS.border,
                    borderWidth: 1.5,
                  }}
                >
                  {isEnabled && <Check size={14} color={COLORS.onPrimary} strokeWidth={3} />}
                </View>
              </AnimatedPressable>
            );
          })}

          {/* ── Unit Amount Section ── */}
          <Text
            style={{
              color: COLORS.accent,
              fontSize: 12,
              fontWeight: "700",
              textTransform: "uppercase",
              letterSpacing: 0.8,
              marginTop: 20,
              marginBottom: 12,
            }}
          >
            Unit Amount
          </Text>

          <View
            style={{
              flexDirection: "row",
              gap: 8,
            }}
          >
            {BET_UNITS.map((unit) => {
              const isSelected = betUnit === unit;
              return (
                <AnimatedPressable
                  key={unit}
                  onPress={() => {
                    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
                    setBetUnit(unit);
                  }}
                  style={{
                    flex: 1,
                    paddingVertical: 12,
                    borderRadius: RADII.md,
                    alignItems: "center",
                    backgroundColor: isSelected
                      ? COLORS.accentGlow
                      : COLORS.card,
                    borderColor: isSelected
                      ? COLORS.accent
                      : COLORS.border,
                    borderWidth: 1.5,
                  }}
                >
                  <Text
                    style={{
                      color: isSelected ? COLORS.accent : COLORS.textDim,
                      fontSize: 16,
                      fontWeight: "700",
                    }}
                  >
                    ${unit}
                  </Text>
                </AnimatedPressable>
              );
            })}
          </View>
        </ScrollView>

        {/* Bottom Save Button */}
        <View
          style={{
            position: "absolute",
            bottom: 0,
            left: 0,
            right: 0,
            padding: 20,
            paddingBottom: Platform.OS === "ios" ? 36 : 20,
            backgroundColor: COLORS.bg,
            borderTopWidth: 1,
            borderTopColor: COLORS.border,
          }}
        >
          <AnimatedPressable
            onPress={handleSave}
            style={{
              backgroundColor: COLORS.accent,
              borderRadius: RADII.md,
              paddingVertical: 16,
              alignItems: "center",
            }}
          >
            <Text
              style={{
                color: COLORS.onPrimary,
                fontSize: 16,
                fontWeight: "800",
              }}
            >
              Save Changes
            </Text>
          </AnimatedPressable>
        </View>
      </KeyboardAvoidingView>
    </SafeScreen>
  );
}
