import React from "react";
import { View, Text } from "react-native";
import { FlashList } from "@shopify/flash-list";
import { COLORS, FONTS } from "../ui/theme";
import { formatToPar } from "../utils/formatters";
import { lastThreePlayedHoleChips } from "../ui/leaderboard-hole-strip";
import type { LeaderboardRoundScore } from "../engine/leaderboard-rows";
import type { Player, StrokePlayResult } from "../engine/types";
import type { LeaderboardRow } from "../engine/leaderboard-rows";
import type { Contest } from "../stores/contest-store";

type LeaderboardDisplayRow = StrokePlayResult
  & Omit<Partial<Pick<LeaderboardRow, "rankLabel" | "thru" | "teeTime" | "isYou">>, "isYou">
  & { isYou?: boolean };

type LeaderboardResultsListProps = {
  /** Ranked rows for the active Gross/Net mode (buildLeaderboard output), already sorted. */
  /** Rows enriched with rank, You state, THRU, and tee time before rendering. */
  results: LeaderboardDisplayRow[];
  /**
   * Compatibility for existing callers/tests that hand over raw results and a
   * prepared field-rank lookup. The production contest screen supplies enriched
   * rows directly, avoiding per-cell rank scans.
   */
  rankByPlayerId?: Map<string, {
    rankLabel: string;
    tied: boolean;
    isYou?: boolean;
    thru?: "F" | number | null;
    teeTime?: string | null;
    r1?: LeaderboardRoundScore | null;
    today?: LeaderboardRoundScore | null;
  }>;
  /** All players in the current view, used to resolve holes played. */
  allPlayers: Player[];
  /** Players whose recent-form strokes drive the last-3-holes strip. */
  recentPlayers: Player[];
  contest: Contest;
  ListHeaderComponent?: React.ReactElement | null;
  ListFooterComponent?: React.ReactElement | null;
};

/**
 * Virtualized individual leaderboard. Tournament Director events reach 72+ players
 * (AUG-253), so the ranked rows are rendered with a FlashList recycler instead of
 * mapping every row into a ScrollView (AUG-614 / re-cut on current main, AUG-253b).
 * Gross/Net lives in the list header. Recent-hole markers use the contest course par.
 * FlashList 2.0.2 (MIT) auto-measures row height, so no fixed height is set.
 */
export function LeaderboardResultsList({
  results,
  rankByPlayerId,
  allPlayers,
  recentPlayers,
  contest,
  ListHeaderComponent,
  ListFooterComponent,
}: LeaderboardResultsListProps) {
  const playerById = new Map(allPlayers.map((player) => [player.id, player]));
  const recentScoresByPlayerId = new Map(recentPlayers.map((player) => [player.id, player.scores]));
  const scoreCounts = new Map<number, number>();
  for (const result of results) scoreCounts.set(result.total, (scoreCounts.get(result.total) ?? 0) + 1);
  const firstRankByTotal = new Map<number, number>();
  for (let index = 0; index < results.length; index += 1) {
    if (!firstRankByTotal.has(results[index].total)) firstRankByTotal.set(results[index].total, index + 1);
  }
  const fallbackRanks = new Map<string, { rankLabel: string; tied: boolean }>();
  for (const result of results) {
    if (fallbackRanks.has(result.playerId)) continue;
    const rank = firstRankByTotal.get(result.total) ?? 0;
    const tied = (scoreCounts.get(result.total) ?? 0) > 1;
    fallbackRanks.set(result.playerId, { rankLabel: tied ? `T${rank}` : `${rank}`, tied });
  }
  const fallbackThru = new Map<string, "F" | number | null>();
  for (const player of allPlayers) {
    const holes = player.scores.filter((score) => score > 0).length;
    fallbackThru.set(player.id, holes === 0 ? null : holes === contest.course.holes.length ? "F" : holes);
  }

  // AUG-253v: multi-round tournaments pass round-level data (r1/today + current-round
  // thru) through rankByPlayerId; when present we render the Figma 15:2 column layout.
  const showRoundColumns = Array.from(rankByPlayerId?.values() ?? []).some(
    (row) => Object.prototype.hasOwnProperty.call(row, "r1") || Object.prototype.hasOwnProperty.call(row, "today"),
  );
  const columnsHeader = showRoundColumns ? (
    <View testID="leaderboard-round-columns" style={{
      flexDirection: "row", alignItems: "center", gap: 4, paddingHorizontal: 8,
      height: 28, borderBottomWidth: 1, borderBottomColor: COLORS.outline,
    }}>
      <Text testID="leaderboard-column-header-pos" style={{ width: 30, fontFamily: FONTS.regular, fontSize: 10, color: COLORS.textDim }}>POS</Text>
      <Text testID="leaderboard-column-header-player" style={{ flex: 1, fontFamily: FONTS.regular, fontSize: 10, color: COLORS.textDim }}>PLAYER</Text>
      <Text testID="leaderboard-column-header-topar" style={{ width: 44, textAlign: "right", fontFamily: FONTS.regular, fontSize: 10, color: COLORS.textDim }}>TO PAR</Text>
      <Text testID="leaderboard-column-header-thru" style={{ width: 58, textAlign: "right", fontFamily: FONTS.regular, fontSize: 10, color: COLORS.textDim }}>THRU</Text>
      <Text testID="leaderboard-column-header-r1" style={{ width: 30, textAlign: "right", fontFamily: FONTS.regular, fontSize: 10, color: COLORS.textDim }}>R1</Text>
      <Text testID="leaderboard-column-header-today" style={{ width: 44, textAlign: "right", fontFamily: FONTS.regular, fontSize: 10, color: COLORS.textDim }}>TODAY</Text>
    </View>
  ) : (
    <View style={{ flexDirection: "row", gap: 5, alignItems: "center", paddingVertical: 8,
      borderTopWidth: 2, borderTopColor: COLORS.primary, borderBottomWidth: 1, borderBottomColor: COLORS.outline }}>
      {["Pos", "Player", "Thru", "Total", "To par"].map((label, index) => <Text key={label}
        style={{ flex: index === 1 ? 1 : undefined, width: [30, undefined, 48, 40, 48][index],
          fontFamily: FONTS.semibold, fontSize: 11, color: COLORS.textDim, letterSpacing: 0.4,
          textTransform: "uppercase", textAlign: index > 1 ? "right" : "left" }}>{label}</Text>)}
    </View>
  );
  return (
    <View style={{ flex: 1, backgroundColor: COLORS.bg }}>
      <FlashList
        data={results}
        keyExtractor={(r) => r.playerId}
        contentContainerStyle={{ paddingHorizontal: 20, paddingTop: 12, paddingBottom: 20 }}
        showsVerticalScrollIndicator={false}
        ListHeaderComponent={<>{ListHeaderComponent}{columnsHeader}</>}
        ListEmptyComponent={<Text style={{ paddingVertical: 16, fontFamily: FONTS.regular, color: COLORS.textDim }}>No matching players</Text>}
        ListFooterComponent={ListFooterComponent}
        renderItem={({ item: r }) => {
          const player = playerById.get(r.playerId);
          const recentScores = recentScoresByPlayerId.get(r.playerId) ?? [];
          const ranked = rankByPlayerId?.get(r.playerId);
          const fallbackRank = fallbackRanks.get(r.playerId);
          const rankLabel = r.rankLabel ?? ranked?.rankLabel ?? fallbackRank?.rankLabel ?? "—";
          // The row model pins You after computing field ranks, so this badge does not
          // imply that the current user leads. Keep the prepared row's field rank intact.
          const isYou = r.isYou === true || ranked?.isYou === true;
          const thru = r.thru === undefined ? fallbackThru.get(r.playerId) ?? null : r.thru;
          const teeTime = r.teeTime ?? null;
          // AUG-253v: a multi-round row carries r1/today (+ current-round thru) via ranked;
          // render the compact column layout then instead of the default card row.
          const rowHasRoundColumns = !!ranked && (
            Object.prototype.hasOwnProperty.call(ranked, "r1") ||
            Object.prototype.hasOwnProperty.call(ranked, "today")
          );
          // Par source is the contest course per AUG-620 brief item 8 (contest.course.holes[i].par),
          // not the active-round course; chip pars stay stable regardless of tournament round.
          const lastHoles = lastThreePlayedHoleChips(recentScores, contest.course.holes);

          return (
            <View
              testID={`leaderboard-player-${r.name}`}
              style={rowHasRoundColumns ? {
                backgroundColor: isYou ? COLORS.surfaceHighest : "transparent",
                height: 44,
                paddingHorizontal: 8,
                flexDirection: "row",
                alignItems: "center",
                gap: 4,
                borderBottomWidth: 1,
                borderBottomColor: COLORS.outline,
              } : {
                minHeight: 62,
                paddingVertical: 8,
                borderBottomWidth: 1,
                borderBottomColor: COLORS.outline,
                flexDirection: "row",
                alignItems: "center",
                gap: 5,
              }}
            >
              {rowHasRoundColumns ? (
                <>
                  <Text testID={`leaderboard-pos-${r.playerId}`} style={{ width: 30, fontFamily: FONTS.semibold, fontSize: 14, color: COLORS.textDim }}>
                    {rankLabel}
                  </Text>
                  <View style={{ flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center", gap: 4 }}>
                    {isYou && (
                      <Text testID={`leaderboard-you-chip-${r.playerId}`} accessibilityLabel="Your row" style={{ fontFamily: FONTS.semibold, fontSize: 13, color: COLORS.primary }}>
                        You
                      </Text>
                    )}
                    <Text testID={`leaderboard-name-${r.playerId}`} numberOfLines={1} style={{ flexShrink: 1, fontFamily: isYou ? FONTS.semibold : FONTS.regular, fontSize: 14, color: COLORS.text }}>
                      {isYou ? `— ${r.name}` : r.name}
                    </Text>
                  </View>
                  <Text testID={`leaderboard-topar-${r.name}`} style={{ width: 44, textAlign: "right", fontFamily: FONTS.semibold, fontSize: 16, color: r.toPar < 0 ? COLORS.primary : r.toPar > 0 ? COLORS.error : COLORS.text }}>
                    {formatToPar(r.toPar).replace("-", "−")}
                  </Text>
                  <Text testID={`leaderboard-thru-${r.playerId}`} style={{ width: 58, textAlign: "right", fontFamily: FONTS.medium, fontSize: 12, color: COLORS.text }}>
                    {ranked?.thru === "F" ? "F" : ranked?.thru ?? ranked?.teeTime ?? "—"}
                  </Text>
                  <Text testID={`leaderboard-r1-${r.playerId}`} style={{ width: 30, textAlign: "right", fontFamily: FONTS.medium, fontSize: 12, color: COLORS.textDim }}>
                    {ranked?.r1 == null ? "—" : ranked.r1.total}
                  </Text>
                  <Text testID={`leaderboard-today-${r.playerId}`} style={{ width: 44, textAlign: "right", fontFamily: FONTS.semibold, fontSize: 14, color: ranked?.today && ranked.today.toPar < 0 ? COLORS.primary : ranked?.today && ranked.today.toPar > 0 ? COLORS.error : COLORS.text }}>
                    {ranked?.today == null ? "—" : formatToPar(ranked.today.toPar).replace("-", "−")}
                  </Text>
                </>
              ) : (
                <>
                  <Text testID={`leaderboard-rank-${r.playerId}`}
                    style={{ width: 30, fontFamily: FONTS.headline, fontSize: 19, color: COLORS.textDim }}>
                    {rankLabel}
                  </Text>
                  <View style={{ flex: 1, minWidth: 0, gap: 4 }}>
                    <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
                      {player?.team && contest.hasTeams && <View style={{
                        height: 8, width: 8, borderRadius: 4,
                        backgroundColor: player.team === "A" ? COLORS.primary : COLORS.secondary,
                      }} />}
                      <Text testID={`leaderboard-name-${r.playerId}`} style={{
                        flexShrink: 1, fontFamily: FONTS.semibold, fontSize: 17, color: COLORS.text,
                      }}>{r.name}</Text>
                      {isYou && <View testID={`leaderboard-you-chip-${r.playerId}`} accessibilityLabel="Your row">
                        <Text style={{ fontFamily: FONTS.semibold, fontSize: 12, color: COLORS.primary }}>You</Text>
                      </View>}
                    </View>
                    {lastHoles.length > 0 && <View style={{ flexDirection: "row", gap: 4 }}>
                      {lastHoles.map(({ score, index, shape, color, filled }) => {
                        const chipColor = color === "error" ? COLORS.error : COLORS.primary;
                        return <View key={index} testID={`leaderboard-hole-chip-${r.playerId}-${index}`}
                          accessibilityLabel={`Hole ${index + 1}: ${score} strokes`}
                          style={{ minWidth: 20, height: 20, borderRadius: shape === "circle" ? 10 : 0,
                            borderWidth: 1, borderColor: chipColor, backgroundColor: filled ? chipColor : "transparent",
                            alignItems: "center", justifyContent: "center" }}>
                          <Text style={{ fontFamily: FONTS.score, fontSize: 11, color: filled ? COLORS.onPrimary : COLORS.text }}>{score}</Text>
                        </View>;
                      })}
                    </View>}
                  </View>
                  <Text testID={`leaderboard-thru-${r.playerId}`} accessibilityLabel={`THRU ${thru ?? teeTime ?? "not started"}`}
                    style={{ width: 48, textAlign: "right", fontFamily: FONTS.regular, fontSize: 14, color: COLORS.text }}>
                    {thru ?? teeTime ?? "—"}
                  </Text>
                  <Text testID={`leaderboard-total-${r.name}`} style={{
                    width: 40, textAlign: "right", fontFamily: FONTS.regular, fontSize: 15, fontVariant: ["tabular-nums"], color: COLORS.text,
                  }}>{r.total}</Text>
                  <Text testID={`leaderboard-topar-${r.name}`} style={{
                    width: 48, textAlign: "right", fontFamily: FONTS.headline, fontSize: 24, color: COLORS.text,
                  }}>{formatToPar(r.toPar).replace("-", "−")}</Text>
                </>
              )}
            </View>
          );
        }}
      />
    </View>
  );
}
