import type { Contest } from '../stores/contest-store';
import { roundPayload } from './tournament-sync-plan';
import { OWNER_INVITE_UNAVAILABLE } from './owner-invite';
/** Explicit opt-in for new, empty rounds. Retrying keeps the same contest ID. */
export async function enrollNewRound(contest: Contest, actor: string, api: {
  create(row: Record<string, unknown>): Promise<void>;
  rpc(name: string, args: Record<string, unknown>): Promise<any>;
}): Promise<string> {
  // A restored server round is never a new local enrollment, even with zero scores.
  if (contest.remoteRestored) throw Error(OWNER_INVITE_UNAVAILABLE);
  if (contest.status === 'completed') throw Error('This round has already ended.');
  if (contest.creatorId && contest.creatorId !== actor) throw Error('Only the organizer can enable sharing.');
  const rounds = contest.rounds ?? [{id: contest.id, number: 1, name: contest.name, course: contest.course, groups: contest.groups}];
  if (rounds.some(r => r.groups.some(g => g.players.some(p => p.scores.some(s => s !== 0))))) throw Error('Online sharing requires an empty round. Existing scores need import review.');
  await api.create({id: contest.id, owner_id: actor, name: contest.name, course: contest.course, invite_code: contest.joinCode, ...(contest.eventKind ? {event_kind: contest.eventKind, is_tournament: contest.eventKind === 'tournament'} : {}), protocol: 0, sync_enabled: false});
  const cap = await api.rpc('sync_capabilities', {contest_id: contest.id});
  if (cap.protocol !== 1) await api.rpc('enroll_contest', {contest_id: contest.id, expected_revision: cap.revision});
  for (const round of rounds) {
    const payload: any = roundPayload(round, contest);
    if (payload.groups[0]?.players[0]) payload.groups[0].players[0].host = true;
    await api.rpc('sync_round_bundle', {contest_id: contest.id, payload});
  }
  await api.rpc('fetch_snapshot', {contest_id: contest.id, after_revision: 0});
  return contest.joinCode!;
}


/** Existing backends can host the established game before the early-end migration is installed. */
export async function insertHostRound(row: Record<string, unknown>, insert: (row: Record<string, unknown>) =>
  PromiseLike<{ error: { code: string; message: string } | null }>) {
  let { error } = await insert(row);
  if ('event_kind' in row && error && ['42703', 'PGRST204'].includes(error.code) && error.message.includes('event_kind')) {
    const { event_kind, ...compatible } = row;
    ({ error } = await insert(compatible));
  }
  if (error && error.code !== '23505') throw error;
}
