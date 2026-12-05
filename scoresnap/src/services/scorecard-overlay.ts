import type { Contest, ContestGroup } from '../stores/contest-store';
import type { SyncSnapshotV1 } from '../../../docs/xdevice/sync-contract-v1';

/** Render-only: authorized cells never mutate local scores or enqueue writes. */
export function overlayScorecard(contest: Contest, snapshot?: SyncSnapshotV1): Contest {
  if (!snapshot || snapshot.contest_id !== contest.id || snapshot.protocol !== 1) return contest;
  const { ended_early_at: endedAt, resumed_at: resumedAt, last_early_end_at: previousEnd } = snapshot.capabilities ?? {};
  if (contest.remoteLifecycleRevision !== undefined && snapshot.revision < contest.remoteLifecycleRevision) return contest;
  const resumed = !!resumedAt && !!previousEnd;
  if (contest.completionReason === 'ended_early' && !endedAt &&
      (!resumed || (previousEnd !== contest.endedAt && (contest.remoteLifecycleRevision === undefined ||
        snapshot.revision <= contest.remoteLifecycleRevision)))) return contest;
  if (contest.status === 'completed' && !contest.completionReason && !snapshot.completed) return contest;
  if (contest.onlineResumeGeneration && !resumed && (!endedAt || endedAt === contest.lastEarlyEndAt)) return contest;
  const mapped = (kind: 'round' | 'player', id: string) => snapshot.id_map.find(m => m.kind === kind && m.local_id === id)?.server_id ?? id;
  const groups = (local: ContestGroup[], localRound: string) => {
    const remote = snapshot.rounds.find(r => r.id === mapped('round', localRound)) ?? (contest.remoteRestored && localRound === contest.id ? snapshot.rounds[0] : undefined);
    if (!remote) return local;
    return local.map(g => ({ ...g, players: g.players.map(p => {
      const player = remote.players.find(r => r.id === mapped('player', p.id));
      if (!player) return p;
      // After a trusted early end, only accepted scores belong to the frozen record.
      const scores = endedAt ? new Array(p.scores.length).fill(0) : [...p.scores];
      for (const cell of player.cells) {
        const edit = contest.onlineEdits?.[JSON.stringify([localRound, p.id, cell.hole])];
        if (edit && !endedAt && (edit.resumedAt ?? null) === (resumedAt ?? null)) { scores[cell.hole - 1] = edit.strokes; continue; }
        scores[cell.hole - 1] = cell.strokes ?? 0;
      }
      return { ...p, scores };
    }) }));
  };
  return { ...contest,
    ...(snapshot.capabilities?.event_kind && contest.eventKind !== 'tournament' ? { eventKind: snapshot.capabilities.event_kind } : {}),
    ...(endedAt || resumed ? { remoteLifecycleRevision: snapshot.revision } : {}),
    ...(resumed ? { resumedAt, lastEarlyEndAt: previousEnd, onlineResumeGeneration:resumedAt, watchResumeGeneration:resumedAt } : {}),
    ...(resumed && !endedAt ? { status: snapshot.completed ? 'completed' as const : 'active' as const,
      completionReason: undefined, endedAt: undefined, earlySettlementPending: undefined } : {}),
    ...(endedAt ? { status: 'completed', completionReason: 'ended_early', endedAt } as const : {}),
    groups: groups(contest.groups, contest.id),
    rounds: contest.rounds?.map(r => ({ ...r, groups: groups(r.groups, r.id) })) };
}

/** Evidence of a local-only import must not disappear when a server ledger is frozen. */
export function hasUnconfirmedLocalStrokes(contest: Contest, snapshot: SyncSnapshotV1): boolean {
  const round = snapshot.rounds[0];
  if (!round || snapshot.rounds.length !== 1) return true;
  return contest.groups.some(group => group.players.some(player => {
    const mapped = snapshot.id_map.find(entry => entry.kind === 'player' && entry.local_id === player.id)?.server_id ?? player.id;
    const remote = round.players.find(p => p.id === mapped);
    if (!remote) return true;
    return player.scores.some((strokes, i) => strokes > 0 && !remote.cells.some(cell =>
      cell.hole === i + 1 && cell.version > 0 && (!snapshot.capabilities?.resumed_at || cell.strokes !== null)));
  }));
}
