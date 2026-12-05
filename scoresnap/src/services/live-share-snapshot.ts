import { calculateContestSettlement, hasUnsettledRoundInputs, teamCardPlayers } from "../engine/contest-results";
import type { Contest } from '../stores/contest-store';
import { calcStrokePlay } from '../engine/calculators/stroke-play';
import { calculateSettlement } from '../engine/settlement';
import type { Player } from '../engine/types';

export const validShareToken = (token: unknown): token is string => typeof token === 'string' && /^[a-f0-9]{64}$/.test(token);
export const linkExpired = (expiresAt: string, now = Date.now()) => !Number.isFinite(Date.parse(expiresAt)) || Date.parse(expiresAt) <= now;

export interface SharedRound {
  completed: boolean;
  resumedAt?: string;
  eventKind?: Contest['eventKind'];
  completionReason?: 'ended_early';
  settlementPending?: boolean;
  endedEarly?: boolean;
  players: { displayName: string; scores: number[]; total: number; toPar: number }[];
  games: { game: string; pending?:boolean; standings: { displayName: string; units: number }[] }[];
}

/**
 * Get tournament players with aggregated scores across all rounds
 * Inline version to avoid importing from contest-store (which imports React Native)
 */
function getTournamentPlayers(contest: Contest): Player[] {
  if (!contest.isTournament || !contest.rounds) {
    return contest.groups.flatMap((g) => g.players);
  }

  // Aggregate scores across all rounds
  const playerMap = new Map<string, Player>();

  for (const round of contest.rounds) {
    for (const group of round.groups) {
      for (const player of group.players) {
        const existing = playerMap.get(player.id);
        if (!existing) {
          playerMap.set(player.id, {
            ...player,
            scores: [...player.scores], // Clone for aggregation
          });
        } else {
          // Add this round's scores to the cumulative total
          for (let i = 0; i < player.scores.length; i++) {
            if (player.scores[i] > 0) {
              existing.scores[i] = (existing.scores[i] || 0) + player.scores[i];
            }
          }
        }
      }
    }
  }

  return Array.from(playerMap.values());
}

export function buildSnapshot(contest: Contest): SharedRound {
  // For tournaments, aggregate scores across all rounds; for legacy, use groups directly
  const allPlayers = contest.gameConfig?.rulesVersion===1 && contest.games.some(g=>g==="alternate_shot"||g==="chapman")?teamCardPlayers(contest):contest.isTournament
    ? getTournamentPlayers(contest)
    : contest.groups.flatMap(g => g.players);
  const players = allPlayers.map(p => ({ ...p, scores: Array.from({ length: Math.min(18, contest.course.holes.length) }, (_, i) => {
    const n = p.scores[i];
    return Number.isInteger(n) && n >= 0 && n <= 99 ? n : 0;
  }) }));
  const totals = calcStrokePlay(players, contest.course);
  return {
    completed: contest.status === 'completed',
    ...(contest.watchResumeGeneration ? { resumedAt: contest.watchResumeGeneration } : {}),
    ...(contest.eventKind ? { eventKind: contest.eventKind } : {}),
    ...(contest.completionReason === 'ended_early' ? { endedEarly: true, completionReason: contest.completionReason, settlementPending: hasUnsettledRoundInputs(contest) } : {}),
    players: players.map(p => {
      const r = totals.find(r => r.playerId === p.id)!;
      return { displayName: p.name.trim().slice(0, 80), scores: p.scores.slice(0, contest.course.holes.length).map(n => Number.isInteger(n) && n >= 0 && n <= 99 ? n : 0), total: r.total, toPar: r.toPar };
    }),
    games: contest.games.map(game => {
      const result = calculateContestSettlement(contest, [game], 1);
      return { game, ...(result.pending?{pending:true}:{}), standings: players.map(p => ({ displayName: p.name.trim().slice(0, 80), units: p.name.startsWith("Team ") && contest.games.some(g=>g==="alternate_shot"||g==="chapman") ? contest.groups.flatMap(g=>g.players).filter(member=>member.team===p.team).reduce((sum,member)=>sum+(result.netByPlayer[member.name]??0),0) : result.netByPlayer[p.name] || 0 })) };
    }),
  };
}


/** A retried end can return a previously sealed watch card. Restore its exact scores using the watch projection's names. */
export function applySealedWatchCard(contest: Contest, frozen: SharedRound): Contest {
  const current = buildSnapshot({ ...contest, status: 'completed', completionReason:'ended_early' });
  const sameScores = Array.isArray(frozen.players) && current.players.length === frozen.players.length &&
    current.players.every((p, i) => p.displayName === frozen.players[i].displayName &&
      JSON.stringify(p.scores) === JSON.stringify(frozen.players[i].scores));
  if (sameScores) return { ...contest, earlySettlementPending: frozen.settlementPending === true };
  const names = frozen.players?.map(p => p.displayName);
  if (!Array.isArray(names) || names.length !== current.players.length || new Set(names).size !== names.length)
    throw Error('The saved scoreboard could not be matched to this roster.');
  const frozenScores = new Map(frozen.players.map(p => [p.displayName, p.scores]));
  for (const p of current.players) {
    const scores = frozenScores.get(p.displayName);
    if (!scores || scores.length !== p.scores.length || scores.some(n => !Number.isInteger(n) || n < 0 || n > 99))
      throw Error('The saved scoreboard could not be matched to this card.');
  }
  const changed = current.players.some(p => p.scores.some((n, i) => frozenScores.get(p.displayName)![i] !== n));
  const withheld = frozen.settlementPending === true || (frozen.settlementPending !== false && changed);
  if (!changed) return { ...contest, earlySettlementPending: withheld };
  if (contest.gameConfig?.rulesVersion === 1 && contest.games.some(g => g === 'alternate_shot' || g === 'chapman')) {
    const group = contest.groups[0], key = 'default/' + group.id;
    const auxiliary = contest.auxiliaryByScope?.[key] ?? contest.auxiliaryData ?? {};
    const teamCards = { ...auxiliary.teamCards };
    for (const team of new Set(group.players.map(p => p.team!))) {
      const scores = frozenScores.get(('Team ' + team).trim().slice(0,80))!;
      scores.forEach((score, i) => { teamCards[i+1] = { ...teamCards[i+1], [team]: score }; });
    }
    return { ...contest, earlySettlementPending: withheld, auxiliaryByScope: { ...contest.auxiliaryByScope, [key]: { ...auxiliary, teamCards } } };
  }
  return { ...contest, earlySettlementPending: withheld, groups: contest.groups.map(g => ({ ...g, players: g.players.map(p =>
    ({ ...p, scores: [...frozenScores.get(p.name.trim().slice(0,80))!] })) })) };
}
