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

/** Eligibility for the organizer action. Shared mutations still require an owner-authorized server receipt. */
export function mayEndRoundEarly(contest: Contest, actor: RoundActor): boolean {
  if (contest.status !== 'active' || contest.eventKind !== 'ordinary' || isTournamentStructure(contest) ||
      !actor.actorId || actor.guestBound || contest.isDemo) return false;
  if (actor.membership) {
    return !actor.anonymous && actor.membership.role === 'host' && actor.membership.status === 'approved';
  }
  return !contest.remoteRestored && contest.creatorId === actor.actorId &&
    (!actor.anonymous || contest.localCreator === true);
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
