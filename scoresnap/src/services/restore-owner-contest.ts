import type { Contest } from '../stores/contest-store';
import type { SyncSnapshotV1, SpectatorBoardV1 } from '../../../docs/xdevice/sync-contract-v1';
import { snapshotOwnerInviteCode } from './owner-invite';
/** Build a local calculation model; only the host recovery path can consume an owner invite. */
export function restoreOwnerContest(s: SyncSnapshotV1 | SpectatorBoardV1): Contest {
  const authenticated = 'capabilities' in s ? s : undefined;
  const endedAt = authenticated?.capabilities?.ended_early_at || ('ended_early_at' in s ? s.ended_early_at : null);
  const local = (kind: string, id: string) => s.id_map.find(m => m.kind === kind && m.server_id === id)?.local_id ?? id;
  const course = (c: SyncSnapshotV1['course']) => ({ name: c.name ?? 'Course', holes: c.holes.map((h, i) => ({ num: h.num ?? i + 1, par: h.par ?? 4, hcp: h.hcp ?? i + 1, yards: h.yards ?? 0 })) });
  const rounds = s.rounds.map(r => ({ id: local('round', r.id), number: r.number, name: r.name, course: course(r.course), groups: r.groups.map(g => ({ id: local('group', g.id), name: g.name, players: r.players.filter(p => p.group_id === g.id).map(p => ({ id: local('player', p.id), name: p.displayName, handicap: p.handicap, team: p.team, scores: Array.from({ length: 18 }, (_, i) => p.cells.find(c => c.hole === i + 1)?.strokes ?? 0) })) })) }));
  return { remoteRestored: true, onlineSharingAttempted: true, eventKind: authenticated?.capabilities?.event_kind ?? undefined,
    ...(authenticated?.capabilities?.resumed_at && authenticated.capabilities.last_early_end_at ? {
      resumedAt: authenticated.capabilities.resumed_at, onlineResumeGeneration: authenticated.capabilities.resumed_at,
      watchResumeGeneration: authenticated.capabilities.resumed_at, lastEarlyEndAt: authenticated.capabilities.last_early_end_at } : {}),
    ...(authenticated && (endedAt || authenticated.capabilities?.resumed_at) ? { remoteLifecycleRevision: authenticated.revision } : {}),
    ...(endedAt ? { completionReason: 'ended_early', endedAt } : {}),
    joinCode: snapshotOwnerInviteCode(s.contest_id, authenticated), id: s.contest_id, name: s.name, course: course(s.course), groups: rounds[0]?.groups ?? [], rounds, isTournament: rounds.length > 1, currentRound: 1, status: s.completed || endedAt ? 'completed' : 'active', games: s.games, gameConfig: s.game_settings?.gameConfig, betUnit: s.game_settings?.betUnit ?? 5, hasTeams: s.game_settings?.hasTeams ?? false, createdAt: new Date().toISOString() };
}
