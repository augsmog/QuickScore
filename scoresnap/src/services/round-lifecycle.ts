import type { Contest } from '../stores/contest-store';
import type { Membership } from './online-client';
import { hasUnsettledRoundInputs } from '../engine/contest-results';

export type EventKind = 'ordinary' | 'tournament';

export function isTournamentStructure(contest: Contest): boolean {
  return contest.isTournament === true || (contest.rounds?.length ?? 0) > 1 ||
    contest.groups.length > 1 || !!contest.rounds?.some(round => round.groups.length > 1);
}

export interface RoundActor {
  actorId?: string | null;
  anonymous: boolean;
  membership?: Pick<Membership, 'role' | 'status'>;
  guestBound?: boolean;
}

/** Shared mutations also require an owner-authorized server receipt. */
function isOrdinaryRoundHost(contest: Contest, actor: RoundActor): boolean {
  if (contest.eventKind !== 'ordinary' || isTournamentStructure(contest) ||
      !actor.actorId || actor.guestBound || contest.isDemo) return false;
  if (actor.membership) {
    return !actor.anonymous && actor.membership.role === 'host' && actor.membership.status === 'approved';
  }
  return !contest.remoteRestored && contest.creatorId === actor.actorId &&
    (!actor.anonymous || contest.localCreator === true);
}

export function mayEndRoundEarly(contest: Contest, actor: RoundActor): boolean {
  return contest.status === 'active' && isOrdinaryRoundHost(contest, actor);
}

export function mayResumeRound(contest: Contest, actor: RoundActor): boolean {
  return contest.status === 'completed' && contest.completionReason === 'ended_early' &&
    Number.isFinite(Date.parse(contest.endedAt ?? '')) && isOrdinaryRoundHost(contest, actor);
}

/** Remove current closure markers, keeping the exact ended episode that the organizer resumed. */
export function resumedRound(contest: Contest, lastEarlyEndAt: string, resumedAt: string): Contest {
  const { completionReason, endedAt, earlySettlementPending, ...card } = contest;
  return { ...card, status: 'active', lastEarlyEndAt, resumedAt };
}

/** Keeps historical local cards eligible for full, formal completion. Online tournaments use group submissions. */
export function mayFinalizeOnDevice(contest: Contest, actor: RoundActor): boolean {
  if (contest.status !== 'active' || actor.guestBound) return false;
  if (actor.membership && (actor.anonymous || actor.membership.status !== 'approved' || actor.membership.role !== 'host')) return false;
  if ((contest.eventKind === 'tournament' || isTournamentStructure(contest)) &&
      (contest.onlineSharingAttempted || actor.membership || contest.remoteRestored)) return false;
  if (actor.membership) return true;
  if (contest.remoteRestored) return false;
  return contest.creatorId ? contest.creatorId === actor.actorId : !contest.eventKind;
}

export function earlyEndHasUnsettledResults(contest: Contest): boolean {
  return contest.completionReason === 'ended_early' && hasUnsettledRoundInputs(contest);
}
