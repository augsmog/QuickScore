import type { Contest } from '../stores/contest-store';
import type { Membership, OnlineSnapshot } from './online-client';
import type { QueuedScore } from './score-outbox';
import { canSync } from './sync-v1';

/** Map physical hole labels to ledger slots before calling this function. Pin the reviewed
 * blank's version so a later refresh can never turn the scan into an overwrite. */
export function reviewedScoreWrites(contest: Contest, roundId: string, cells: readonly {
  playerId: string; holeIndex: number; strokes: number;
}[], event: { membership: Membership; snapshot: OnlineSnapshot } | undefined, enabled: boolean, token: () => string) {
  const snapshot = event?.snapshot;
  if (!snapshot || snapshot.contest_id !== contest.id || !canSync(enabled, snapshot.capabilities, contest.id) ||
      snapshot.completed || (snapshot.capabilities.resumed_at ?? null) !== (contest.onlineResumeGeneration ?? null))
    throw Error('Shared scan: Refresh the shared scorecard before saving this scan.');
  const member = event.membership;
  if (member.status !== 'approved' || member.role === 'viewer') throw Error('Shared scan: Scoring access is required to save this scan.');
  const serverId = (kind: 'round' | 'player', id: string) =>
    snapshot.id_map.find(m => m.kind === kind && m.local_id === id)?.server_id ?? id;
  const restoredRound = contest.remoteRestored && !contest.isTournament ? contest.rounds?.find(r => r.number === (contest.currentRound ?? 1)) : undefined;
  const round = snapshot.rounds.find(r => r.id === serverId('round', restoredRound?.id ?? roundId));
  const scores: QueuedScore[] = [];
  const edits: NonNullable<Contest['onlineEdits']> = {};
  for (const cell of cells) {
    const player = round?.players.find(p => p.id === serverId('player', cell.playerId));
    const hole = cell.holeIndex + 1;
    const remote = player?.cells.find(c => c.hole === hole);
    if (!round || !player || !remote) throw Error('Shared scan: Refresh the shared scorecard before saving this scan.');
    if (member.role === 'player' && member.player_id !== player.id) throw Error('Shared scan: Scoring access is required to save this scan.');
    if (remote.strokes === cell.strokes) continue;
    if (remote.strokes !== null) throw Error('Shared scan: A reviewed score changed. Refresh the shared scorecard and review it again.');
    const localCell = JSON.stringify([roundId, cell.playerId, hole]);
    const localEdit = token();
    scores.push({ draft: { contest_id: contest.id, round_id: round.id, player_id: player.id,
      hole, strokes: cell.strokes, action: 'set' }, expected: remote.version, localEdit, localCell });
    edits[localCell] = { token: localEdit, strokes: cell.strokes, ...(contest.onlineResumeGeneration ? { resumedAt: contest.onlineResumeGeneration } : {}) };
  }
  return { scores, edits };
}
