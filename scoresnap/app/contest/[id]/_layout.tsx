import { SafeScreen } from "../../../src/ui/SafeScreen";
import { RoundStatusSheet } from "../../../src/ui/RoundStatusSheet";
import { ContestJoinCode } from "../../../src/ui/ContestJoinCode";
import { ScoreFlags } from "../../../src/ui/ScoreFlags";
import { isCompactViewport } from "../../../src/ui/compact-viewport";
import { useState, useCallback } from "react";
import { Dimensions, View, Text, Pressable } from "react-native";
import { Slot, useLocalSearchParams, usePathname, useRouter } from "expo-router";
import { ChevronLeft, ChevronDown, Camera, Edit3, Calendar, ClipboardCheck } from "lucide-react-native";
import * as Haptics from "expo-haptics";
import { COLORS, FONTS, RADII } from "../../../src/ui/theme";
import { useContestStore } from "../../../src/stores/contest-store";
import { AnimatedPressable } from "../../../src/ui/AnimatedPressable";
import { contestChildHref } from "../../../src/ui/contest-back";

const TABS = [
  { key: "scorecard", label: "Scorecard" },
  { key: "leaderboard", label: "Leaderboard" },
  { key: "games", label: "Games" },
  { key: "settlement", label: "Settlement" },
] as const;

type TabKey = (typeof TABS)[number]["key"];

export default function ContestLayout() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const router = useRouter();
  const pathname = usePathname();
  const contest = useContestStore((s) =>
    s.contests.find((c) => c.id === id)
  );
  const [statusOpen, setStatusOpen] = useState(false);
  const closeStatus = useCallback(() => setStatusOpen(false), []);
  const route = pathname.replace(/\/$/, "").split("/").slice(3).join("/");
  const activeTab: TabKey = TABS.find((tab) => tab.key === route)?.key ?? "scorecard";
  const isTabRoute = route === "" || TABS.some((tab) => tab.key === route);

  const handleTabPress = useCallback(
    (tabKey: TabKey) => {
      Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
      if (tabKey === activeTab) return;
      router.replace(`/contest/${id}/${tabKey}` as any);
    },
    [activeTab, id, router]
  );

  if (!contest) {
    return (
      <SafeScreen style={{ flex: 1, backgroundColor: COLORS.bg }} edges={["top", "bottom"]}>
        <View style={{ flex: 1, alignItems: "center", justifyContent: "center", paddingHorizontal: 32 }}>
          <Text style={{ fontSize: 48, marginBottom: 16 }}>🔍</Text>
          <Text style={{ color: COLORS.text, fontSize: 18, fontWeight: "700", textAlign: "center", marginBottom: 8 }}>
            Contest Not Found
          </Text>
          <Text style={{ color: COLORS.textDim, fontSize: 14, textAlign: "center", marginBottom: 20 }}>
            This contest may have been deleted or doesn't exist.
          </Text>
          <AnimatedPressable
            onPress={() => router.canGoBack() ? router.back() : router.replace("/")}
            style={{
              backgroundColor: COLORS.accent,
              borderRadius: RADII.md,
              paddingVertical: 12,
              paddingHorizontal: 24,
            }}
          >
            <Text style={{ color: COLORS.onPrimary, fontWeight: "700", fontSize: 15 }}>Go Back</Text>
          </AnimatedPressable>
        </View>
      </SafeScreen>
    );
  }

  const allPlayers = contest.groups.flatMap(g => g.players);
  const compactViewport = isCompactViewport(Dimensions.get("window"));
  const ended = contest.completionReason === "ended_early";
  const active = contest.status === "active";
  const directAction = {
    minWidth: 44, minHeight: 44, alignItems: "center", justifyContent: "center",
  } as const;

  return (
    // Keep exactly one Slot mounted across child routes so Expo Router preserves history.
    <SafeScreen testID={isTabRoute ? "contest-screen" : undefined} style={{ flex: 1, backgroundColor: COLORS.bg }} edges={isTabRoute ? ["top", "bottom"] : []}>
      {isTabRoute ? <View testID="contest-header" style={{ backgroundColor: COLORS.pine }}>
        <View style={{ flexDirection: "row", alignItems: "center", paddingHorizontal: compactViewport ? 3 : 9, paddingTop: 2 }}>
          <AnimatedPressable accessibilityRole="button" accessibilityLabel="Back" onPress={() => router.back()} style={directAction}>
            <ChevronLeft size={21} color={COLORS.bg} />
          </AnimatedPressable>
          <Pressable testID="round-status-chip" accessibilityRole="button" accessibilityLabel={`${contest.name}, round status`}
            onPress={() => setStatusOpen(true)}
            style={{ flex: 1, minWidth: 0, minHeight: 44, flexDirection: "row", alignItems: "center", gap: 5 }}>
            <Text numberOfLines={1} style={{ flexShrink: 1, color: COLORS.bg, fontFamily: FONTS.headline, fontSize: 20 }}>{contest.name}</Text>
            <ChevronDown size={14} color={COLORS.bg} />
          </Pressable>
          {active && contest.isTournament && (
            <AnimatedPressable testID="round-tournament-rounds" accessibilityRole="button" accessibilityLabel="Tournament rounds"
              onPress={() => router.push(contestChildHref(id, "tournament-rounds", activeTab) as any)} style={directAction}>
              <Calendar size={18} color={COLORS.bg} />
            </AnimatedPressable>
          )}
          {active && (
            <AnimatedPressable testID="round-edit" accessibilityRole="button" accessibilityLabel="Edit contest"
              onPress={() => router.push(contestChildHref(id, "edit", activeTab) as any)} style={directAction}>
              <Edit3 size={18} color={COLORS.bg} />
            </AnimatedPressable>
          )}
          {!ended && <AnimatedPressable testID="round-scan-full" accessibilityRole="button" accessibilityLabel="Scan full scorecard"
            onPress={() => router.push(`/scan?contestId=${id}`)} style={directAction}>
            <Camera size={20} color={COLORS.bg} />
          </AnimatedPressable>}
          {active && (
            <AnimatedPressable testID="round-scan-partial" accessibilityRole="button" accessibilityLabel="Scan partial card"
              onPress={() => router.push(`/scan?contestId=${id}&mode=partial`)} style={directAction}>
              <ClipboardCheck size={18} color={COLORS.bg} />
            </AnimatedPressable>
          )}
        </View>
        {contest.hasTeams && contest.teamAName && contest.teamBName && !ended && (
          <View style={{ flexDirection: "row", paddingHorizontal: 18, paddingVertical: 5, gap: 18 }}>
            {(["A","B"] as const).map(team => <Text key={team} style={{ color: COLORS.bg, fontFamily: FONTS.semibold, flexShrink: 1 }}>
              {team === "A" ? contest.teamAName : contest.teamBName} · {allPlayers.filter(p => p.team === team).reduce((sum,p) => sum + p.scores.reduce((a,b) => a+b,0),0)}
            </Text>)}
          </View>
        )}
        <View style={{ flexDirection: "row", paddingHorizontal: 10, borderBottomWidth: 1, borderBottomColor: "#526C56" }}>
          {TABS.map((tab) => (
            <Pressable key={tab.key}
              accessibilityRole="tab"
              accessibilityLabel={tab.label}
              accessibilityState={{ selected: activeTab === tab.key }}
              aria-selected={activeTab === tab.key}
              onPress={() => handleTabPress(tab.key)}
              style={{ flex: 1, minHeight: 44, alignItems: "center", justifyContent: "center",
                borderBottomWidth: 2, borderBottomColor: activeTab === tab.key ? "#E5E2C5" : "transparent" }}>
              <Text numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.85} style={{ fontFamily: activeTab === tab.key ? FONTS.bold : FONTS.medium,
                fontSize: 13, color: activeTab === tab.key ? COLORS.bg : "#CAD6C6" }}>{tab.label}</Text>
            </Pressable>
          ))}
        </View>
      </View> : null}

      {/* Keep the organizer invite visible on the round; sync controls stay in the sheet. */}
      {isTabRoute && !ended ? <ContestJoinCode contest={contest} /> : null}
      {/* Score changes waiting for a decision show on every round tab until settled. */}
      {isTabRoute && !ended ? <ScoreFlags contest={contest} /> : null}

      <Slot />
      {isTabRoute ? <RoundStatusSheet contest={contest} visible={statusOpen} onClose={closeStatus} /> : null}
    </SafeScreen>
  );
}
