import { ACTUAL_INPUT_GAMES, actualInputLedger, normalizeAuxiliaryData } from '../engine/actual-inputs';
import { scopedAuxiliary } from '../engine/contest-results';
import { validBisque, validJokers } from '../engine/declarations';
import { configForGame, type AuxiliaryData, type Course, type GameType } from '../engine/types';
import type { Contest, ContestGroup } from '../stores/contest-store';

export interface ScorecardHole {
  /** The course label and the one-based position used by the score-entry route. */
  hole: number;
  index: number;
  enteredCount: number;
  expectedCount: number;
  missingCount: number;
  missingNames: string[];
}

export interface ScorecardCompleteness {
  /** Describes strokes only. Game declarations and confirmations are reported separately. */
  state: 'empty' | 'partial' | 'complete' | 'unknown';
  totalHoles: number;
  completeHoles: number;
  enteredScores: number;
  expectedScores: number;
  reviewHoles: ScorecardHole[];
  partialHoles: ScorecardHole[];
  gapHoles: ScorecardHole[];
  untouchedHoles: number[];
  sideGameInputs: 'none' | 'ready' | 'pending' | 'unknown';
  firstReviewHole: number | null;
  firstReviewIndex: number | null;
}

type SideInputs = ScorecardCompleteness['sideGameInputs'];
const recorded = (value: unknown) => typeof value === 'number' && Number.isSafeInteger(value) && value > 0 && value <= 99;
const sharedBall = (game: GameType) => game === 'alternate_shot' || game === 'chapman';
const eventKeys: Partial<Record<GameType, keyof AuxiliaryData>> = {
  wolf: 'wolf', hammer: 'hammer', snake: 'snake', greenies: 'greenies', bingo_bango_bongo: 'bbb',
  nassau: 'junk', nassau_press: 'junk',
};

function groupInputs(contest: Contest, group: ContestGroup, course: Course, roundId?: string): SideInputs {
  const statuses: SideInputs[] = [];
  const full = course.holes.every((_, i) => group.players.every(p => recorded(p.scores[i])));
  const auxiliary = scopedAuxiliary(contest, group.id, roundId);
  for (const game of new Set(contest.games)) {
    const versioned = contest.gameConfig?.rulesVersion === 1;
    const config = versioned ? configForGame(contest.gameConfig!, game) : contest.gameConfig;
    const joker = versioned && game === 'stableford' && config?.jokerEnabled;
    const bisque = versioned && game === 'match_play' && config?.bisqueHandicap;
    const junk = versioned && (game === 'nassau' || game === 'nassau_press') && config?.junkNassau;
    if (joker) statuses.push(validJokers(group.players, course, auxiliary) ? 'ready' : 'pending');
    if (bisque) {
      const missingDeclaration = course.holes.some((_, i) => group.players.some(p => recorded(p.scores[i])) &&
        !auxiliary.bisque?.[i + 1]?.beforePlay);
      statuses.push(validBisque(group.players, course, auxiliary) ? 'ready' : full || missingDeclaration ? 'pending' : 'unknown');
    }
    if (!ACTUAL_INPUT_GAMES.includes(game) && !junk) continue;
    if (game === 'greenies' && course.holes.every(h => h.par !== 3)) continue;
    const events = normalizeAuxiliaryData(auxiliary)[eventKeys[game]!];
    if (full) {
      statuses.push(actualInputLedger(game, group.players, course, auxiliary, config).pending ? 'pending' : 'ready');
    } else {
      // The ledger also stops on missing strokes. Only identify a missing event separately when
      // its hole already has every stroke, including explicit null/empty confirmations.
      const absent = course.holes.some((h, i) => (game !== 'greenies' || h.par === 3) &&
        group.players.every(p => recorded(p.scores[i])) && events?.[i + 1] === undefined);
      statuses.push(absent ? 'pending' : 'unknown');
    }
  }
  return combineInputs(statuses);
}

function combineInputs(states: SideInputs[]): SideInputs {
  if (states.includes('pending')) return 'pending';
  if (states.includes('unknown')) return 'unknown';
  return states.includes('ready') ? 'ready' : 'none';
}

function unavailable(totalHoles = 0): ScorecardCompleteness {
  return { state:'unknown', totalHoles, completeHoles:0, enteredScores:0, expectedScores:0,
    reviewHoles:[], partialHoles:[], gapHoles:[], untouchedHoles:[], sideGameInputs:'unknown', firstReviewHole:null, firstReviewIndex:null };
}

/** Derive the active scorecard from the same persisted or authorized overlaid contest shown to the golfer. */
export function scorecardCompleteness(contest: Contest): ScorecardCompleteness {
  const selected = contest.currentRound ?? (contest.rounds?.length === 1 ? contest.rounds[0].number : undefined);
  const round = contest.isTournament ? contest.rounds?.find(r => r.number === selected) : undefined;
  if (contest.isTournament && (!round || !contest.rounds?.length)) return unavailable();
  const course = round?.course ?? contest.course;
  const holes = Array.isArray(course?.holes) ? course.holes.map(h => h?.num) : undefined;
  if (!holes?.length || holes.length > 18 || holes.some(n => !Number.isInteger(n) || n < 1 || n > 18) ||
      new Set(holes).size !== holes.length) return unavailable();
  const groups = round?.groups ?? contest.groups;
  if (!Array.isArray(groups) || !groups.length || groups.some(g => !Array.isArray(g?.players) || !g.players.length)) return unavailable(holes.length);
  const teams = contest.gameConfig?.rulesVersion === 1 && contest.games.some(sharedBall);
  // The current setup disallows mixing shared-ball and individual formats. Such older or
  // imported versioned records have no single reliable set of required scoring units.
  if (teams && contest.games.some(g => !sharedBall(g))) return unavailable(holes.length);

  const units = new Map<string, { label: string; groupName: string; row: number; entered: Set<number> }>();
  const slots = holes.map((_, i) => i);
  const between = new Set<number>();
  const orders: number[][] = [];
  const inputStates: SideInputs[] = [];
  for (const group of groups) {
    const observed = new Set<number>();
    const aux = scopedAuxiliary(contest, group.id, round?.id);
    for (const [row, player] of group.players.entries()) {
      if (!player?.id || (teams && (!group.id || !player.team?.trim()))) return unavailable(holes.length);
      const key = teams ? JSON.stringify([group.id,player.team]) : player.id;
      const label = teams ? (player.team!.startsWith('Team ') ? player.team! : 'Team ' + player.team) : player.name?.trim() || '';
      const unit = units.get(key) ?? { label, groupName:group.name || group.id, row:row + 1, entered:new Set<number>() };
      if (unit.label !== label) return unavailable(holes.length);
      for (const i of slots) {
        if (recorded(teams ? aux.teamCards?.[i + 1]?.[player.team!] : player.scores?.[i])) {
          unit.entered.add(i);
          observed.add(i);
        }
      }
      units.set(key, unit);
    }
    const startType = round?.startType ?? contest.startType;
    const start = startType === 'tee_times' ? 0 : group.startSlot ? holes.indexOf(group.startSlot.hole) :
      startType === 'shotgun' ? -1 : 0;
    const order = start < 0 ? slots : [...slots.slice(start), ...slots.slice(0, start)];
    orders.push(order);
    if (start >= 0) {
      const observedSlots = order.filter(i => observed.has(i));
      if (observedSlots.length > 1) {
        const first = order.indexOf(observedSlots[0]), last = order.indexOf(observedSlots[observedSlots.length - 1]);
        for (const i of order.slice(first + 1, last)) if (!observed.has(i)) between.add(i);
      }
    }
    try {
      inputStates.push(groupInputs(contest, group, course, round?.id));
    } catch {
      inputStates.push('unknown');
    }
  }

  // Different groups may start on different holes. Their observations never manufacture a gap
  // between those groups. Use printed card order when there is no common starting order.
  const order = orders.every(o => o[0] === orders[0][0]) ? orders[0] : slots;
  const result = unavailable(holes.length);
  result.expectedScores = holes.length * units.size;
  result.sideGameInputs = combineInputs(inputStates);
  const roster = [...units.values()].map(unit => {
    const matches = [...units.values()].filter(other => other.label === unit.label);
    if (!unit.label || matches.length === 1) return unit;
    const sameGroup = matches.filter(other => other.groupName === unit.groupName);
    const context = sameGroup.length > 1 ? `${unit.groupName}, row ${unit.row}` : unit.groupName;
    return { ...unit, label:`${unit.label} (${context})` };
  });
  for (const i of order) {
    const missing = roster.filter(u => !u.entered.has(i));
    const enteredCount = roster.length - missing.length;
    result.enteredScores += enteredCount;
    if (!missing.length) { result.completeHoles++; continue; }
    if (enteredCount === 0 && !between.has(i)) { result.untouchedHoles.push(holes[i]); continue; }
    const detail = { hole:holes[i], index:i + 1, enteredCount, expectedCount:roster.length, missingCount:missing.length,
      missingNames:missing.map(u => u.label).filter(Boolean) };
    result.reviewHoles.push(detail);
    (enteredCount ? result.partialHoles : result.gapHoles).push(detail);
    if (result.firstReviewIndex === null) {
      result.firstReviewIndex = detail.index;
      result.firstReviewHole = detail.hole;
    }
  }
  result.state = result.enteredScores === 0 ? 'empty' : result.enteredScores === result.expectedScores ? 'complete' : 'partial';
  return result;
}
