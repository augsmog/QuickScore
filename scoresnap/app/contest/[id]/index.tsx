import { ScorecardGaps } from "../../../src/ui/ScorecardGaps";
import { scorecardCompleteness } from "../../../src/services/scorecard-completeness";
import { showAlert } from "@/services/platform-alert";
import { ClubhouseHoleHeader, CLUBHOUSE, useClubhouseHole, viewClubhouseHole } from "../../../src/ui/ClubhouseHoleHeader";
import { EndRoundAction, useRoundActor } from "../../../src/ui/EndRoundAction";
import { mayEndRoundEarly, mayFinalizeOnDevice } from "../../../src/services/round-lifecycle";
import { SafeScreen } from "../../../src/ui/SafeScreen";
import { isCompactViewport } from "../../../src/ui/compact-viewport";
import { allScoredOnHole as computeAllScoredOnHole, playersNeedingPar } from "../../../src/ui/hole-nav";
import { onlineEnabled } from '../../../src/services/cross-device';
import { useOnlineStore } from '../../../src/stores/online-store';
import { overlayScorecard } from '../../../src/services/scorecard-overlay';
import { executionGameConfig } from "../../../src/engine/types";
import { actualInputLedger, ACTUAL_INPUT_GAMES } from "../../../src/engine/actual-inputs";
import { PrePlayDeclarations } from "../../../src/ui/PrePlayDeclarations";
import { scopedAuxiliary, hasUnsettledRoundInputs, liveRoundCourse, liveSkinsStatus, liveNassauLabels } from "../../../src/engine/contest-results";
import { calcNassauRules } from "../../../src/engine/calculators/nassau";
import { useState, useCallback, useMemo, useRef } from "react";
import {
  View,
  Text,
  ScrollView,
  Pressable,
  StyleSheet,
  Platform,
  Dimensions,
} from "react-native";
import { useLocalSearchParams } from "expo-router";
import {
  ChevronLeft,
  ChevronRight,
  Minus,
  Plus,
} from "lucide-react-native";
import Animated, { FadeIn } from "react-native-reanimated";
import * as Haptics from "expo-haptics";
import {
  COLORS,
  FONTS,
  RADII,
  scoreName,
} from "../../../src/ui/theme";
import { useContestStore, getActiveGroups, type Contest } from "../../../src/stores/contest-store";
import AuxiliaryPrompt, {
  needsAuxiliaryPrompt,
  AuxPromptResult,
} from "../../../src/ui/AuxiliaryPrompt";
import { HoleInfo } from "../../../src/engine/types";
import { calcNassauPress } from "../../../src/engine/calculators/nassau-press";
import { calcStrokePlay } from "../../../src/engine/calculators/stroke-play";
import { HOLE_NAV_TARGET, SCORE_STEPPER_TARGET } from "../../../src/ui/score-entry-metrics";
import { posthog } from "../../../src/config/posthog";
import { useFlagStore } from "../../../src/stores/flag-store";
import { flaggedOnHole } from "../../../src/services/score-flags";
import { FlagBadge } from "../../../src/ui/ScoreFlags";
import { ReopenBanner, useReopen } from "../../../src/ui/ReopenBanner";

export default function ScorecardScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const savedContest = useContestStore((s) =>
    s.contests.find((c) => c.id === id)
  );

  const snapshot = useOnlineStore(s => s.events[id]?.snapshot);
  const displayContest = savedContest && onlineEnabled && savedContest.completionReason !== "ended_early" ? overlayScorecard(savedContest, snapshot) : savedContest;
  const contest=displayContest?{...displayContest,gameConfig:executionGameConfig(displayContest.games,displayContest.gameConfig)}:undefined;
  if (!contest || !getActiveGroups(contest).length) return null;
  return <ContestScorecard key={`${contest.id}/${contest.currentRound ?? 1}`} contest={contest} />;
}

function ContestScorecard({ contest }: { contest: Contest }) {
  const id = contest.id;
  const actor = useRoundActor(id);
  const currentHole = useClubhouseHole(contest);
  const setCurrentHole = useCallback((hole: number) => viewClubhouseHole(contest, hole), [contest]);
  const updateScore = useContestStore((s) => s.updateScore);
  const completeContest = useContestStore((s) => s.completeContest);
  const updateAuxiliaryData = useContestStore((s) => s.updateAuxiliaryData);

  const flags = useFlagStore(s => s.flags[id]);
  const flagged = useMemo(() => flaggedOnHole(flags ?? [], currentHole), [flags, currentHole]);
  const [selectedGroup, setSelectedGroup] = useState(0);
  const [showAuxPrompt, setShowAuxPrompt] = useState(false);
  const [declaration,setDeclaration]=useState<"wolf"|"bisque"|"jokerDeclarations"|null>(null);


  // For tournaments, use current round's groups; for legacy, use contest groups
  const activeGroups = getActiveGroups(contest);
  const group = activeGroups[Math.min(selectedGroup, activeGroups.length - 1)];

  const activeRound=contest.isTournament?contest.rounds?.find(r=>r.number===contest.currentRound):undefined;
  const course = liveRoundCourse(contest);
  const sharedCard=contest.gameConfig?.rulesVersion===1 && contest.games.some(g=>g==="alternate_shot" || g==="chapman");
  const auxiliary=scopedAuxiliary(contest,group.id,activeRound?.id);
  const displayPlayers=sharedCard?group.players.filter((p,i,all)=>all.findIndex(q=>q.team===p.team)===i).map(p=>({...p,name:`Team ${p.team}`,scores:course.holes.map((_,i)=>auxiliary.teamCards?.[i+1]?.[p.team!]??0)})):group.players;
  // Check if all players on current hole have scores
  const allScoredOnHole = computeAllScoredOnHole(displayPlayers, currentHole);
  const holeData = course.holes[currentHole - 1];
  const holeNumber = holeData?.num ?? currentHole;
  const par = holeData?.par ?? 0;
  const validPar = Number.isInteger(par) && par > 0;
  const isCompleted = contest.status === "completed";
  const scroll = useRef<ScrollView>(null);
  // A finalized, shared round can be reopened for one hour to fix a score. Fixes go straight
  // to the server; the local card stays locked and shows what the server holds.
  const ended = contest.completionReason === "ended_early";
  const endedSummary = useMemo(() => ended ? scorecardCompleteness(contest) : null, [contest, ended]);
  const reviewHole = (index: number) => {
    setCurrentHole(index);
    scroll.current?.scrollTo({ y: 0, animated: false });
  };
  const reopen = useReopen(contest.id, isCompleted && !ended);
  const reopened = reopen.state === "reopened";
  const locked = isCompleted && (ended || !reopened);
  const fixRound = contest.isTournament ? contest.currentRound ?? 1 : 1;
  const compactViewport = isCompactViewport(Dimensions.get("window"));

  // iPhone SE-class heights (<700) need a few more px reclaimed above and within the
  // player-score list so the second player's score row clears the fold without
  // scrolling once the safe-area top inset is reserved (AUG-1243).
  const veryCompact = Dimensions.get("window").height < 700;

  // Build current-hole scores map for AuxiliaryPrompt (Tier 2 games)
  const currentPlayerScores = useMemo(() => {
    const map = new Map<string, number>();
    for (const p of group.players) {
      map.set(p.id, p.scores[currentHole - 1] || 0);
    }
    return map;
  }, [group.players, currentHole]);

  // Wolf rotation order
  const wolfOrder = useMemo(
    () => group.players.map((p) => p.id),
    [group.players]
  );

  const currentHoleInfo: HoleInfo = holeData || {
    num: currentHole,
    par,
    hcp: 0,
    yards: 0,
  };

  // ── Live game status (Nassau press, skins carryover, etc.) ──
  const liveGameStatus = useMemo(() => {
    if (ended) return [];
    const statuses: { label: string; detail: string; color: string }[] = [];
    const players = group.players;

    // Nassau / Nassau Press status
    if (
      (contest.games.includes("nassau") || contest.games.includes("nassau_press")) &&
      players.length >= 2
    ) {
      const ledger = contest.gameConfig?.rulesVersion === 1 ? calcNassauRules(players, course, contest.games.includes("nassau_press"), contest.gameConfig) : undefined;
      const result = ledger ? {...ledger,presses:ledger.bets.filter(b => b.parent).map(b => ({startHole:b.start}))} : calcNassauPress(players[0], players[1]);
      const isBack9 = currentHole > 9;
      const nineStatus = isBack9 ? result.back : result.front;
      const nineName = isBack9 ? "Back 9" : "Front 9";
      const { leader, down: downPlayer } = liveNassauLabels(result, nineStatus);

      if (Math.abs(nineStatus) >= 1) {
        statuses.push({
          label: `${nineName}: ${leader} ${Math.abs(nineStatus)} UP`,
          detail: "",
          color: COLORS.primary,
        });
      }

      if (result.presses.length > 0) {
        statuses.push({
          label: `PRESS! (${result.presses.length} active)`,
          detail: `Started hole ${result.presses[result.presses.length - 1].startHole}`,
          color: COLORS.warn,
        });
      }

      // Detect if press is about to trigger (someone is exactly 2 down)
      if (!ledger && Math.abs(nineStatus) === 2 && result.presses.length === 0) {
        statuses.push({
          label: `${downPlayer} is 2-DOWN`,
          detail: "Auto-press triggered!",
          color: COLORS.error,
        });
      }
    }

    if(contest.gameConfig?.rulesVersion===1)for(const game of contest.games.filter(g=>ACTUAL_INPUT_GAMES.includes(g))){const result=actualInputLedger(game,players,course,auxiliary,contest.gameConfig);statuses.push({label:`${game.replace(/_/g," ")}: ${result.pending?"pending":"confirmed"}`,detail:`${result.holes} confirmed holes · ${players.map(p=>`${p.name} ${result.totals[p.name]}u`).join(", ")}`,color:result.pending?COLORS.warn:COLORS.primary});}
    // Skins carryover status
    if (
      (contest.games.includes("skins") || contest.games.includes("skins_carry"))
    ) {
      const result = liveSkinsStatus(contest, group.id);
      const carriedSkins = result?.remaining ?? 0;
      if (carriedSkins > 0) {
        statuses.push({
          label: `${carriedSkins} skin${carriedSkins > 1 ? "s" : ""} carrying`,
          detail: "Unawarded units in this scope",
          color: COLORS.gold,
        });
      }
    }

    return statuses;
  }, [group.players, currentHole, contest.games, course, contest.gameConfig, auxiliary, activeGroups, group.id, ended]);

  // ── Score adjustment via +/- buttons ──
  const adjustScore = useCallback(
    (playerId: string, delta: number) => {
      if (locked) return;
      Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);

      const player = displayPlayers.find((p) => p.id === playerId);
      if (!player) return;

      const currentScore = player.scores[currentHole - 1] || 0;
      // If no score entered yet, start from par
      if (!currentScore && !validPar) return;
      const baseScore = currentScore > 0 ? currentScore : par;
      const newScore = Math.max(1, Math.min(15, baseScore + delta));
      if (isCompleted) { void reopen.fix(fixRound, playerId, currentHole, newScore); return; }

      if(contest.gameConfig?.bisqueHandicap && !auxiliary.bisque?.[currentHole]) {setDeclaration("bisque");return;}
      if(contest.gameConfig?.jokerEnabled && !auxiliary.jokerDeclarations?.[0]) {setDeclaration("jokerDeclarations");return;}
      if(contest.gameConfig?.rulesVersion===1 && contest.games.includes("wolf") && !auxiliary.wolf?.[currentHole]) {setDeclaration("wolf");return;}
      updateScore(contest.id, group.id, playerId, currentHole, newScore);
    },
    [contest, auxiliary, group, displayPlayers, currentHole, par, updateScore, isCompleted, locked, reopen, fixRound]
  );

  // Set a player to exactly par (tap the score display)
  const setToPar = useCallback(
    (playerId: string) => {
      if (locked || !validPar) return;
      Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
      if (isCompleted) { void reopen.fix(fixRound, playerId, currentHole, par); return; }
      if(contest.gameConfig?.bisqueHandicap && !auxiliary.bisque?.[currentHole]) {setDeclaration("bisque");return;}
      if(contest.gameConfig?.jokerEnabled && !auxiliary.jokerDeclarations?.[0]) {setDeclaration("jokerDeclarations");return;}
      if(contest.gameConfig?.rulesVersion===1 && contest.games.includes("wolf") && !auxiliary.wolf?.[currentHole]) {setDeclaration("wolf");return;}
      updateScore(contest.id, group.id, playerId, currentHole, par);
    },
    [contest, auxiliary, group.id, currentHole, par, updateScore, isCompleted, locked, reopen, fixRound]
  );

  // Clear a player's score (long press the score)
  const clearScore = useCallback(
    (playerId: string) => {
      // A finalized card has no empty holes: a reopened fix changes a score, it does not clear one.
      if (isCompleted) return;
      Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Heavy);
      updateScore(contest.id, group.id, playerId, currentHole, 0);
    },
    [contest.id, group.id, currentHole, updateScore, isCompleted]
  );

  // ── Hole Navigation ──
  const advanceToNextHole = useCallback(() => {
    if (currentHole < course.holes.length) {
      setCurrentHole(currentHole + 1);
    }
  }, [currentHole, setCurrentHole, course.holes.length]);

  const handleNextHole = useCallback(() => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);

    if (isCompleted) { advanceToNextHole(); return; }
    const proceed = () => {
      // Check if Tier 2 games need aux input before advancing
      if (contest.gameConfig?.junkNassau || needsAuxiliaryPrompt(contest.games.filter(g=>g!=="wolf" || !auxiliary.wolf?.[currentHole]), currentHoleInfo, currentPlayerScores)) {
        setShowAuxPrompt(true);
      } else {
        advanceToNextHole();
      }
    };

    // Save pars skips the per-score bisque/joker/wolf declaration gates (adjustScore/
    // setToPar): it is an explicit "take par for the rest" shortcut, not a manual entry,
    // so it must not re-surface a declaration prompt for players the scorer is skipping.
    const saveParsAndProceed = () => {
      for (const p of playersNeedingPar(displayPlayers, currentHole)) {
        updateScore(contest.id, group.id, p.id, currentHole, par);
      }
      proceed();
    };

    if (!allScoredOnHole) {
      if (!validPar) { showAlert("Par unavailable", "Enter a score for every player before advancing."); return; }
      showAlert(
        "Confirmation required",
        "Not every player has a score for this hole yet. Save par for the rest, or keep scoring.",
        [
          { text: "Stay", style: "cancel" },
          { text: "Save pars", onPress: saveParsAndProceed },
        ]
      );
      return;
    }

    proceed();
  }, [contest.id, contest.games, contest.gameConfig, auxiliary, currentHole, currentHoleInfo, currentPlayerScores, advanceToNextHole, allScoredOnHole, displayPlayers, group.id, par, updateScore, isCompleted, validPar]);

  const handlePrevHole = useCallback(() => {
    if (currentHole > 1) {
      setCurrentHole(currentHole - 1);
      Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    }
  }, [currentHole, setCurrentHole, course.holes.length]);

  // Handle Tier 2 aux prompt results
  const handleAuxComplete = useCallback(
    (results: AuxPromptResult) => {
      try {
      if (results.junk) updateAuxiliaryData(contest.id,"junk",currentHole,results.junk,group.id);
      if (results.bbb) updateAuxiliaryData(contest.id, "bbb", currentHole, results.bbb, group.id);
      if (results.wolf) {
        updateAuxiliaryData(contest.id, "wolf", currentHole, results.wolf, group.id);
      }
      if (results.hammer) {
        updateAuxiliaryData(contest.id, "hammer", currentHole, results.hammer, group.id);
      }
      if (results.snake) {
        updateAuxiliaryData(contest.id, "snake", currentHole, results.snake, group.id);
      }
      if (results.greenies !== undefined) {
        updateAuxiliaryData(contest.id, "greenies", currentHole, results.greenies, group.id);
      }
      setShowAuxPrompt(false);advanceToNextHole();
      } catch(error){showAlert("Confirm inputs",String(error));}
    },
    [contest.id, group.id, currentHole, updateAuxiliaryData, advanceToNextHole]
  );

  const handleAuxSkip = useCallback(() => {
    setShowAuxPrompt(false);
    advanceToNextHole();
  }, [advanceToNextHole]);

  const canEnd = mayEndRoundEarly(contest, actor);
  const formal = !canEnd && mayFinalizeOnDevice(contest, actor) && !hasUnsettledRoundInputs(contest);
  const finalizeOnDevice = () => {
    if (!formal) return;
    showAlert("Finalize round?", "This locks the completed scorecard and its results.", [
      { text: "Cancel", style: "cancel" },
      { text: "Finalize", onPress: () => {
        try {
          completeContest(contest.id);
          posthog?.capture("round_finalized", { game_ids: contest.games, group_count: activeGroups.length, is_tournament: Boolean(contest.isTournament) });
        } catch (error) { showAlert("Unable to finalize", String(error)); }
      } },
    ]);
  };
  const enteredOnHole = displayPlayers.filter(player => player.scores[currentHole - 1] > 0).length;

  return (
    <View style={{ flex: 1, backgroundColor: COLORS.bg }}>
      <SafeScreen edges={[]} style={{ flex: 1 }}>
        <ReopenBanner reopen={reopen} />
        {/* ── Player Score Steppers ── */}
        <ScrollView ref={scroll}
          style={{ flex: 1, minHeight: 0 }}
          contentContainerStyle={{ paddingBottom: veryCompact ? 2 : 12 }}
          showsVerticalScrollIndicator={false}
        >
          <ClubhouseHoleHeader contest={contest} />
        {!isCompleted && contest.gameConfig?.rulesVersion===1 && <View style={{paddingHorizontal:20}}>
          {contest.games.includes("wolf") && <Pressable disabled={group.players.some(p=>p.scores[currentHole-1]>0)} onPress={()=>setDeclaration("wolf")} style={{minHeight:44,justifyContent:"center"}}><Text style={{color:COLORS.primary,padding:12}}>Record Wolf decision before play {auxiliary.wolf?.[currentHole]?"✓":"— required"}</Text></Pressable>}
          {contest.gameConfig.bisqueHandicap && <Pressable disabled={group.players.some(p=>p.scores[currentHole-1]>0)} onPress={()=>setDeclaration("bisque")}><Text style={{color:COLORS.primary,padding:12}}>Declare 0–2 Bisque strokes before this hole {auxiliary.bisque?.[currentHole]?"✓":"— required"}</Text></Pressable>}
          {contest.gameConfig.jokerEnabled && <Pressable disabled={group.players.some(p=>p.scores.some(n=>n>0))} onPress={()=>setDeclaration("jokerDeclarations")}><Text style={{color:COLORS.primary,padding:12}}>Record two public Joker holes per player before round {auxiliary.jokerDeclarations?.[0]?"✓":"— required"}</Text></Pressable>}
        </View>}
        {!isCompleted && declaration && <PrePlayDeclarations kind={declaration} players={group.players} course={course} hole={currentHole} config={contest.gameConfig??{}} onClose={()=>setDeclaration(null)} onSave={(key,h,value)=>{try{updateAuxiliaryData(contest.id,key,h,value,group.id);}catch(error){showAlert("Invalid declaration",String(error));}}}/>}
        {contest.gameConfig?.progressiveSnake && <Text style={{color:COLORS.textDim,paddingHorizontal:20}}>Progressive Snake exposure: after N changes of holder, each opponent receives {contest.betUnit} × 2^N from the final holder. Maximum with this group: {group.players.length*course.holes.length-1} changes. Unsafe numeric amounts cannot settle.</Text>}
        {/* Live Game Status Banners */}
        {!ended && liveGameStatus.length > 0 && (
          <View style={{ paddingHorizontal: 20, marginBottom: 8, gap: 6 }}>
            {liveGameStatus.map((status, i) => (
              <Animated.View
                key={`${status.label}-${i}`}
                entering={FadeIn.duration(300)}
                style={{
                  backgroundColor: status.color + "18",
                  borderRadius: RADII.md,
                  paddingHorizontal: 14,
                  paddingVertical: 8,
                  flexDirection: "row",
                  alignItems: "center",
                  justifyContent: "space-between",
                }}
              >
                <Text
                  style={{
                    fontFamily: FONTS.bold,
                    fontSize: 12,
                    color: status.color,
                    letterSpacing: 0.5,
                  }}
                >
                  {status.label}
                </Text>
                {status.detail ? (
                  <Text
                    style={{
                      fontFamily: FONTS.medium,
                      fontSize: 11,
                      color: status.color,
                      opacity: 0.8,
                    }}
                  >
                    {status.detail}
                  </Text>
                ) : null}
              </Animated.View>
            ))}
          </View>
        )}

        {/* Group Selector (if multiple groups) */}
        {activeGroups.length > 1 && (
          <View style={{ flexDirection: "row", flexWrap: "wrap", paddingHorizontal: 20, marginBottom: 4, gap: 8 }}>
            {activeGroups.map((g, gi) => (
              <Pressable
                key={g.id}
                onPress={() => {
                  setSelectedGroup(gi);
                }}
                style={{
                  backgroundColor:
                    gi === selectedGroup
                      ? COLORS.primary
                      : COLORS.surfaceMid,
                  borderRadius: RADII.md,
                  paddingHorizontal: 14,
                  paddingVertical: 6,
                  minHeight: 44,
                  justifyContent: "center",
                  alignSelf: "flex-start",
                }}
              >
                <Text
                  style={{
                    fontSize: 12,
                    fontFamily: FONTS.semibold,
                    color:
                      gi === selectedGroup
                        ? COLORS.onPrimary
                        : COLORS.textDim,
                  }}
                >
                  {g.name}
                </Text>
              </Pressable>
            ))}
          </View>
        )}

        <View style={styles.ledger}>
          <View style={styles.sectionHeader}>
            <Text accessibilityRole="header" style={styles.sectionTitle}>{ended ? "Round ended" : locked ? "Final scorecard" : "Player scores"}</Text>
            <Text style={styles.meta}>{locked ? "Scorecard" : `${enteredOnHole} of ${displayPlayers.length} entered`}</Text>
          </View>
          {endedSummary && <ScorecardGaps summary={endedSummary} onReview={reviewHole} ended />}
          {displayPlayers.map(player => {
            const score = player.scores[currentHole - 1] || 0;
            const hasScore = score > 0;
            const displayScore = score || par;
            const diff = hasScore && validPar ? score - par : undefined;
            const total = player.scores.reduce((sum, value) => sum + value, 0);
            const holesPlayed = player.scores.filter(value => value > 0).length;
            const totalToPar = calcStrokePlay([player], course)[0].toPar;
            const knownPars = player.scores.every((value, i) => value <= 0 || Number.isInteger(course.holes[i]?.par) && course.holes[i].par > 0);
            const relative = !knownPars ? "—" : totalToPar === 0 ? "E" : `${totalToPar > 0 ? "+" : "−"}${Math.abs(totalToPar)}`;
            const label = hasScore ? (validPar ? scoreName(score, par) : "Recorded") : locked || !validPar ? "No score" : `Set par ${par}`;
            const scoreValue = <><View style={[styles.scoreMark, diff !== undefined && diff !== 0 && styles.outlined, diff !== undefined && diff < 0 && styles.birdie]}>
              {diff !== undefined && diff >= 2 && <View accessible={false} style={styles.doubleMark} />}
              <Text testID={`score-value-${player.name}`} style={[styles.score, !hasScore && styles.blank]}>{hasScore ? score : "—"}</Text>
            </View><Text style={styles.outcome}>{label}</Text></>;
            const disabled = locked || reopen.busy || (!hasScore && !validPar);
            return <View key={player.id} style={[styles.playerRow, veryCompact && styles.compactRow]}>
              <View style={styles.playerInfo}>
                <View style={styles.nameRow}>
                  {player.team && contest.hasTeams && <View accessibilityLabel={`Team ${player.team}`} style={[styles.team, { backgroundColor: player.team === "A" ? COLORS.primary : COLORS.secondary }]} />}
                  <Text style={styles.playerName}>{player.name}</Text>
                  {flagged.has(player.id) && <FlagBadge />}
                </View>
                {holesPlayed > 0 && <Text style={styles.meta}>{ended ? `${holesPlayed} ${holesPlayed === 1 ? "hole" : "holes"} · ${total} ${total === 1 ? "stroke" : "strokes"}` : `Thru ${holesPlayed} · ${total} (${relative})`}</Text>}
                {!ended && <Text style={styles.handicap}>{player.handicap} hcp</Text>}
              </View>
              {locked ? <View accessible accessibilityLabel={`${player.name}, hole ${holeNumber}, ${hasScore ? score + " strokes" : "no score"}`} style={styles.center}>{scoreValue}</View> : <>
                <Pressable testID={`score-minus-${player.name}`} accessibilityRole="button" accessibilityLabel={`Decrease ${player.name} score`}
                  disabled={disabled || displayScore <= 1} onPress={() => adjustScore(player.id, -1)}
                  style={({ pressed }) => [styles.step, { width: compactViewport ? 44 : SCORE_STEPPER_TARGET, height: compactViewport ? 44 : SCORE_STEPPER_TARGET, opacity: disabled || displayScore <= 1 ? 0.4 : pressed ? 0.7 : 1 }]}>
                  <View style={styles.stepRing}><Minus size={16} color={COLORS.primary} /></View>
                </Pressable>
                <Pressable testID={`score-par-${player.name}`} accessibilityRole="button" accessibilityLabel={hasScore ? `${player.name}, hole ${holeNumber}, ${score} strokes` : `Set ${player.name} score to par`}
                  accessibilityHint={hasScore ? isCompleted ? undefined : "Hold to clear the score." : validPar ? `No score. Record par ${par}.` : "Par unavailable."}
                  accessibilityActions={hasScore && !isCompleted ? [{name:"clear",label:"Clear score"}] : []}
                  onAccessibilityAction={e => { if(e.nativeEvent.actionName === "clear") clearScore(player.id); }}
                  {...(Platform.OS === "web" ? { onKeyDown: (e: { key: string; preventDefault: () => void }) => {
                    if (hasScore && (e.key === "Delete" || e.key === "Backspace")) { e.preventDefault(); clearScore(player.id); }
                  }} : {})}
                  disabled={disabled} onPress={() => { if (!hasScore) setToPar(player.id); }} onLongPress={() => clearScore(player.id)} style={styles.center}>{scoreValue}</Pressable>
                <Pressable testID={`score-plus-${player.name}`} accessibilityRole="button" accessibilityLabel={`Increase ${player.name} score`}
                  disabled={disabled || displayScore >= 15} onPress={() => adjustScore(player.id, 1)}
                  style={({ pressed }) => [styles.step, { width: compactViewport ? 44 : SCORE_STEPPER_TARGET, height: compactViewport ? 44 : SCORE_STEPPER_TARGET, opacity: disabled || displayScore >= 15 ? 0.4 : pressed ? 0.7 : 1 }]}>
                  <View style={styles.stepRing}><Plus size={16} color={COLORS.primary} /></View>
                </Pressable>
              </>}
            </View>;
          })}
        </View>
        </ScrollView>
        <View style={styles.nav}>
          <Pressable testID="score-prev-hole" accessibilityRole="button" accessibilityLabel="Previous hole"
            onPress={handlePrevHole} disabled={currentHole <= 1} style={[styles.navButton, styles.prev, { minHeight: compactViewport ? 44 : HOLE_NAV_TARGET, opacity: currentHole <= 1 ? 0.45 : 1 }]}>
            <ChevronLeft size={16} color={COLORS.primary}/><Text style={styles.prevLabel}>Prev</Text>
          </Pressable>
          <Pressable testID="score-next-hole" accessibilityRole="button" accessibilityLabel="Next hole"
            onPress={handleNextHole} disabled={currentHole >= course.holes.length} style={[styles.navButton, styles.next, { minHeight: compactViewport ? 44 : HOLE_NAV_TARGET, opacity: currentHole >= course.holes.length ? 0.45 : 1 }]}>
            <Text style={styles.nextLabel}>Next hole</Text><ChevronRight size={16} color={COLORS.onPrimary}/>
          </Pressable>
          <EndRoundAction contest={contest} onReviewHole={() => scroll.current?.scrollTo({y: 0, animated: false})} />
          {formal && <Pressable testID="formal-completion" accessibilityRole="button" style={styles.formal} onPress={finalizeOnDevice}>
            <Text style={styles.prevLabel}>{contest.isTournament || contest.eventKind === "tournament" ? "Tournament completion" : "Finalize round"}</Text>
          </Pressable>}
        </View>
      </SafeScreen>

      {/* Tier 2 Game Auxiliary Prompts */}
      <AuxiliaryPrompt
        visible={!isCompleted && showAuxPrompt}
        holeNumber={currentHole}
        holeInfo={currentHoleInfo}
        players={group.players}
        gameConfig={contest.gameConfig}
        wolfConfirmed={!!auxiliary.wolf?.[currentHole]}
        activeGames={contest.games}
        currentPlayerScores={currentPlayerScores}
        wolfOrder={wolfOrder}
        onComplete={handleAuxComplete}
        onSkip={handleAuxSkip}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  ledger: { paddingHorizontal: 20 },
  sectionHeader: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", minHeight: 54, gap: 8, borderBottomWidth: 2, borderBottomColor: CLUBHOUSE.deep },
  sectionTitle: { fontFamily: FONTS.headline, color: CLUBHOUSE.deep, fontSize: 24, letterSpacing: -0.7 },
  playerRow: { flexDirection: "row", alignItems: "center", minHeight: 76, borderBottomWidth: 1, borderBottomColor: CLUBHOUSE.rule },
  compactRow: { minHeight: 65 },
  playerInfo: { flex: 1, minWidth: 0, paddingVertical: 6 },
  nameRow: { flexDirection: "row", alignItems: "center", gap: 4 },
  playerName: { color: CLUBHOUSE.ink, fontSize: 19, fontFamily: FONTS.semibold, flexShrink: 1 },
  team: { width: 7, height: 7, borderRadius: 4 },
  meta: { color: CLUBHOUSE.muted, fontSize: 13, fontFamily: FONTS.regular },
  handicap: { color: CLUBHOUSE.muted, fontSize: 12, fontFamily: FONTS.regular },
  step: { alignItems: "center", justifyContent: "center" },
  stepRing: { width: 31, height: 31, borderRadius: 16, borderWidth: 1, borderColor: "#A8AE98", alignItems: "center", justifyContent: "center" },
  center: { minWidth: 49, minHeight: 54, alignItems: "center", justifyContent: "center" },
  scoreMark: { height: 36, minWidth: 36, alignItems: "center", justifyContent: "center" },
  outlined: { borderWidth: 1, borderColor: "#735761" },
  doubleMark: { position: "absolute", left: 2, right: 2, top: 2, bottom: 2, borderWidth: 1, borderColor: "#735761" },
  birdie: { borderRadius: 18, borderColor: COLORS.primary },
  score: { color: CLUBHOUSE.ink, fontSize: 29, fontFamily: FONTS.headline, fontVariant: ["tabular-nums"] },
  blank: { color: CLUBHOUSE.muted },
  outcome: { fontFamily: FONTS.regular, color: CLUBHOUSE.muted, fontSize: 12, textTransform: "capitalize" },
  nav: { flexDirection: "row", gap: 8, alignItems: "center", paddingHorizontal: 17, paddingVertical: 7, backgroundColor: COLORS.bg, borderTopWidth: 1, borderTopColor: CLUBHOUSE.rule },
  navButton: { borderRadius: 7, alignItems: "center", justifyContent: "center", flexDirection: "row", gap: 4 },
  prev: { flex: 1, borderColor: "#98A58F", borderWidth: 1 },
  next: { flex: 1.4, backgroundColor: COLORS.primary },
  prevLabel: { fontFamily: FONTS.semibold, color: COLORS.primary, fontSize: 15, textAlign: "center" },
  nextLabel: { fontFamily: FONTS.semibold, color: COLORS.onPrimary, fontSize: 15 },
  formal: { maxWidth: 110, minHeight: 44, justifyContent: "center", paddingHorizontal: 4 },
});
