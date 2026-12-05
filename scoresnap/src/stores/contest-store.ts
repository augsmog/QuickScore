import type { FlightRule } from "../engine/flights";
import type { CutRule } from "../engine/cut-line";
import type { EventKind } from '../services/round-lifecycle';
import { useOnlineStore } from './online-store';
import { completeScores } from "../services/ocr-review";
import { REAL_AUTH_CONFIGURED } from "../config/auth";
import { useAuthStore } from "./auth-store";
import { generateJoinCode } from "../services/guest-join";
import { create } from "zustand";
import { persist, createJSONStorage } from "zustand/middleware";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { CONTEST_STORAGE_KEY, createGatedStorage } from "./persisted-keys";
import { GameType, GameConfig, Player, Course, HoleInfo, AuxiliaryData } from "../engine/types";
import type { StartSlot, StartType } from "../engine/group-status";
import { syncRound, syncRoundGroups, syncContestTournamentMeta, syncScore } from "../services/tournament-sync";
import type { PartialImportCell } from "../services/partial-import";

// Track local edits even before the first authorized snapshot (for example after an offline restart).
function tracksOnlineEdits(contestId: string): boolean {
  return !!useOnlineStore.getState().events[contestId] || (REAL_AUTH_CONFIGURED && require('../config/features').CROSS_DEVICE_SHARING_ENABLED);
}

function usesOnlineScoreLedger(contest: Contest): boolean {
  return !!(contest.onlineSharingAttempted || contest.remoteRestored || useOnlineStore.getState().events[contest.id]?.snapshot.protocol === 1);
}

function validateSharedScanScore(strokes: number) {
  if (strokes > 15) throw Error('Shared scan: Enter a score from 1 to 15 for each played hole.');
}

function lifecycle(): typeof import('../services/round-lifecycle') {
  return require('../services/round-lifecycle');
}

// Load new-rule validation at the mutation boundary; legacy guest scoring stays independent of host services.
function validateHostContest(contest:Contest,_tier?:unknown){return require("../engine/contest-validation").validateHostContest(contest,require("./scan-store").useScanStore.getState().tier);}
function validateContestChange(before:Contest,after:Contest){return require("../engine/contest-validation").validateContestChange(before,after);}
function validateAuxiliaryWrite(...args:Parameters<typeof import("../engine/contest-validation").validateAuxiliaryWrite>){return require("../engine/contest-validation").validateAuxiliaryWrite(...args);}
function validateScoreWrite(...args:Parameters<typeof import("../engine/contest-validation").validateScoreWrite>){if(args[0].gameConfig?.rulesVersion===1)return require("../engine/contest-validation").validateScoreWrite(...args);}
function scopeKey(roundId:string|undefined,groupId:string):string{return require("../engine/contest-results").scopeKey(roundId,groupId);}

export interface ContestGroup {
  id: string;
  name: string;
  players: Player[];
  startSlot?: StartSlot;
  teeTime?: string; // "10:03" or "10:03 AM"
  externalId?: string; // External group ID (e.g. from GolfGenius)
}

export interface RoundInfo {
  id: string;
  number: number;
  name: string;
  date?: string;
  course?: Course; // Each round can have a different course
  startType?: StartType;
  groups: ContestGroup[];
}

export interface TeamInfo {
  id: string;
  name: string;
  color?: string;
}

export interface Contest {
  flightRule?: FlightRule;
  cutRule?: CutRule;
  cutAfterRound?: number;
  remoteRestored?: boolean;
  id: string;
  name: string;
  course: Course;
  status: "active" | "completed";
  eventKind?: EventKind;
  creatorId?: string;
  localCreator?: boolean;
  onlineSharingAttempted?: boolean;
  watchSharingAttempted?: boolean;
  completionReason?: "ended_early";
  endedAt?: string;
  earlySettlementPending?: boolean;
  lastEarlyEndAt?: string;
  resumedAt?: string;
  remoteLifecycleRevision?: number;
  onlineResumeGeneration?: string;
  watchResumeGeneration?: string;
  betUnit: number;
  hasTeams: boolean;
  teams?: TeamInfo[]; // up to 20 teams
  // Legacy compat
  teamAName?: string;
  teamBName?: string;
  groups: ContestGroup[];
  games: GameType[];
  gameConfig?: GameConfig;
  createdAt: string;
  auxiliaryData?: AuxiliaryData;
  auxiliaryByScope?: Record<string, AuxiliaryData>;
  isDemo?: boolean;
  joinCode?: string;
  liveShareEnabled?: boolean;
  onlineEdits?: Record<string, { token: string; strokes: number; resumedAt?: string }>;
  // Multi-round tournament support
  rounds?: RoundInfo[];
  startType?: StartType;
  currentRound?: number; // 1-indexed
  isTournament?: boolean;
}

interface ContestState {
  contests: Contest[];
  activeContestId: string | null;

  // Actions
  addContest: (contest: Contest) => void;
  updateContest: (id: string, updates: Partial<Contest>) => void;
  deleteContest: (id: string) => void;
  setActiveContest: (id: string | null) => void;
  getActiveContest: () => Contest | undefined;

  // Score entry
  updateScore: (
    contestId: string,
    groupId: string,
    playerId: string,
    hole: number,
    strokes: number
  ) => void;

  // Bulk score import (from OCR scanning)
  importScores: (
    contestId: string,
    groupId: string,
    playerScores: { source?: "paste" | "ocr"; playerId: string; scores: (number | null)[] }[]
  ) => void;

  applyReviewedPartialImport: (
    contestId: string,
    roundId: string | null,
    groupId: string,
    patch: readonly PartialImportCell[]
  ) => void | Promise<void>;

  completeContest: (id: string) => void;
  endRoundEarly: (id: string) => Promise<void>;
  resumeRound: (id: string, expectedEndedAt?: string) => Promise<void>;

  // Auxiliary data for Tier 2 games (Wolf, Hammer, Snake, Greenies, BBB)
  updateAuxiliaryData: (
    contestId: string,
    gameKey: keyof AuxiliaryData,
    hole: number,
    data: any,
    groupId?: string
  ) => void;

  // Tournament/multi-round support
  setCurrentRound: (contestId: string, roundNumber: number) => void;
  addRound: (contestId: string, roundName?: string) => void;
  updateRoundGroups: (contestId: string, roundNumber: number, groups: ContestGroup[]) => void;
  copyRoundGroups: (contestId: string, fromRound: number, toRound: number) => void;

  // Clear all data (used on sign-out)
  resetAll: () => void;
}

const changingRound = new Set<string>();

function assertNoEndInProgress(id: string) {
  if (changingRound.has(id)) throw new Error("The round is being ended or resumed. Wait for confirmation.");
}

function endActor(id: string) {
  const auth = useAuthStore.getState();
  return {
    actorId: auth.session?.user?.id,
    anonymous: auth.isAnonymous,
    membership: useOnlineStore.getState().events[id]?.membership,
    guestBound: (require('./guest-store') as typeof import('./guest-store')).useGuestStore.getState().bindings.some(b => b.contestId === id),
  };
}

async function changeRoundLifecycle(id: string, action: 'end' | 'resume', get: () => ContestState,
  set: (patch: (state: ContestState) => Partial<ContestState>) => unknown, expectedEndedAt?: string) {
  assertNoEndInProgress(id);
  const guestStore = (require('./guest-store') as typeof import('./guest-store')).useGuestStore;
  if (guestStore.persist && !guestStore.persist.hasHydrated()) await guestStore.persist.rehydrate();
  assertNoEndInProgress(id);
  const card = get().contests.find(c => c.id === id);
  const actor = endActor(id);
  if (!card || !actor.actorId) throw new Error("Only the organizer of an ordinary round can change its status.");
  const resume = action === 'resume';
  if (resume && expectedEndedAt && card.status === 'active' && card.lastEarlyEndAt === expectedEndedAt &&
      card.resumedAt && lifecycle().mayEndRoundEarly(card, actor)) return;
  if (resume && expectedEndedAt && card.endedAt !== expectedEndedAt)
    throw new Error("This round changed. Refresh it before continuing.");
  if (!(resume ? lifecycle().mayResumeRound(card, actor) : lifecycle().mayEndRoundEarly(card, actor)))
    throw new Error(resume ? "Only the organizer can resume an ordinary round that ended early." : "Only the organizer of an ordinary round can end it early.");
  changingRound.add(id);
  try {
    let updated = card;
    const after = Date.parse(card.endedAt ?? card.resumedAt ?? '') || 0;
    let timestamp = new Date(Math.max(Date.now(), after + 1)).toISOString();
    if (card.onlineSharingAttempted || card.remoteRestored || actor.membership) {
      const service = await import('../services/cross-device');
      if (resume) {
        const confirmed = await service.resumeOnlineOrdinaryRound(card, actor.actorId);
        updated = { ...confirmed.contest, onlineResumeGeneration:confirmed.resumedAt, watchResumeGeneration:confirmed.resumedAt };
        timestamp = confirmed.resumedAt;
      } else {
        const confirmed = await service.endOnlineOrdinaryRound(card, actor.actorId);
        updated = confirmed.contest;
        timestamp = confirmed.endedAt;
      }
    } else if (card.watchSharingAttempted || card.liveShareEnabled) {
      const service = await import('../services/live-share');
      if (resume) {
        const confirmed = await service.resumeWatchRound(card, actor.actorId);
        updated = { ...confirmed.contest, watchResumeGeneration:confirmed.resumedAt };
        timestamp = confirmed.resumedAt;
      } else {
        const confirmed = await service.endWatchRound(card, actor.actorId);
        updated = confirmed.contest;
        timestamp = confirmed.endedAt;
      }
    }
    const currentActor = endActor(id);
    if (currentActor.actorId !== actor.actorId || !(resume ? lifecycle().mayResumeRound(card, currentActor) :
      lifecycle().mayEndRoundEarly(card, currentActor))) throw new Error("Organizer access changed. Refresh the round.");
    const next: Contest = resume ? lifecycle().resumedRound(updated, card.endedAt!, timestamp)
      : { ...updated, status: 'completed', completionReason: 'ended_early', endedAt: timestamp };
    try {
      await set(state => ({ contests: state.contests.map(c => {
        if (c.id !== id || (c.remoteLifecycleRevision ?? 0) > (next.remoteLifecycleRevision ?? 0)) return c;
        return next;
      }) }));
    } catch (error) {
      // Zustand updates memory before AsyncStorage confirms. Leave a failed resume locked and retryable.
      if (resume) await set(state => ({ contests: state.contests.map(c => c === next ? card : c) }));
      throw error;
    }
  } finally {
    changingRound.delete(id);
  }
}

export const useContestStore = create<ContestState>()(
  persist(
    (set, get) => ({
      contests: [],
      activeContestId: null,

      addContest: (contest) => {
        // GS-5: explicit offline builds treat the local user as organizer for e2e.
        // Configured builds accept only a real Supabase UUID session, never stub IDs.
        const auth = useAuthStore.getState();
        if (REAL_AUTH_CONFIGURED && (!auth.session || auth.isAnonymous || !/^[0-9a-f-]{36}$/i.test(auth.user?.id || ""))) throw new Error("Sign in to organize a contest.");
        validateHostContest(contest);
        set(state => {
          if (state.contests.some(c => c.id === contest.id)) throw new Error("This round already exists.");
          if (contest.completionReason || contest.endedAt || contest.resumedAt || contest.lastEarlyEndAt || contest.remoteLifecycleRevision !== undefined || contest.onlineResumeGeneration || contest.watchResumeGeneration || contest.remoteRestored)
            throw new Error("Use the verified restore or end action for an existing round.");
          const saved: Contest = { ...contest, creatorId: auth.session?.user?.id, localCreator: !REAL_AUTH_CONFIGURED,
            eventKind: lifecycle().isTournamentStructure(contest) ? "tournament" : "ordinary",
            joinCode: generateJoinCode(state.contests.map(c => c.joinCode || "")) };
          return { contests: [...state.contests, saved] };
        });
      },

      updateContest: (id, updates) =>
        set((state) => ({
          contests: state.contests.map((c) =>
            c.id === id ? (() => {
              assertNoEndInProgress(id);
              const reserved: (keyof Contest)[] = ['id','creatorId','localCreator','eventKind','completionReason','endedAt','earlySettlementPending','lastEarlyEndAt','resumedAt','remoteLifecycleRevision','onlineResumeGeneration','watchResumeGeneration','watchSharingAttempted','onlineSharingAttempted','remoteRestored','status'];
              if (reserved.some(key => key in updates && updates[key] !== c[key])) throw new Error("Use the round's dedicated lifecycle action.");
              if (c.completionReason === 'ended_early' && Object.keys(updates).some(key => key !== 'liveShareEnabled'))
                throw new Error("This ended round is locked.");
              const next = { ...c, ...updates };
              validateContestChange(c, next);
              if (updates.games || updates.gameConfig || updates.groups || updates.rounds) validateHostContest(next);
              if (lifecycle().isTournamentStructure(next)) next.eventKind = 'tournament';
              return next;
            })() : c
          ),
        })),

      deleteContest: (id) =>
        set((state) => ({
          contests: state.contests.filter((c) => c.id !== id),
          activeContestId:
            state.activeContestId === id ? null : state.activeContestId,
        })),

      setActiveContest: (id) => set({ activeContestId: id }),

      getActiveContest: () => {
        const state = get();
        return state.contests.find((c) => c.id === state.activeContestId);
      },

      updateScore: (contestId, groupId, playerId, hole, strokes) => {
        assertNoEndInProgress(contestId);
        let roundId: string | null = useOnlineStore.getState().events[contestId]?.snapshot.protocol === 1 ? contestId : null;
        let roundNumber = 1;
        const onlineEdit = tracksOnlineEdits(contestId) ? require("expo-crypto").randomUUID() as string : undefined;
        set((state) => ({
          contests: state.contests.map((c) => {
            if (c.id !== contestId) return c;
            validateScoreWrite(c,groupId,playerId,hole,strokes);
            // Restored single rounds can have an ID distinct from the contest.
            // Resolve that round through the same ID map used by tournament sync.
            if (c.remoteRestored && !c.isTournament) {
              const restoredRound = c.rounds?.find(r => r.number === (c.currentRound ?? 1));
              if (restoredRound) {
                roundId = restoredRound.id;
                roundNumber = restoredRound.number;
              }
            }
            if(c.status==="completed") throw new Error("Completed contest scores are locked");
            if(c.gameConfig?.rulesVersion===1 && c.games.some(g=>g==="alternate_shot" || g==="chapman")) {
              const round=c.isTournament?c.rounds?.find(r=>r.number===c.currentRound):undefined;
              const group=(round?.groups??c.groups).find(g=>g.id===groupId);
              const player=group?.players.find(p=>p.id===playerId);
              if(!player?.team) throw new Error("Choose a complete team");
              const key=scopeKey(round?.id,groupId), existing=c.auxiliaryByScope?.[key]??{};
              return {...c,auxiliaryByScope:{...c.auxiliaryByScope,[key]:{...existing,teamCards:{...existing.teamCards,[hole]:{...existing.teamCards?.[hole],[player.team]:strokes}}}}};
            }
            if (onlineEdit) {
              const localRound = c.isTournament ? c.rounds?.find(r => r.number === c.currentRound)?.id : c.id;
              c = { ...c, onlineEdits: { ...c.onlineEdits, [JSON.stringify([localRound, playerId, hole])]: { token: onlineEdit, strokes, ...(c.onlineResumeGeneration ? { resumedAt: c.onlineResumeGeneration } : {}) } } };
            }
            // For tournaments, update the current round's groups
            if (c.isTournament && c.rounds && c.currentRound) {
              const currentRound = c.rounds.find(r => r.number === c.currentRound);
              if (currentRound) {
                roundId = currentRound.id;
                roundNumber = currentRound.number;
              }
              return {
                ...c,
                rounds: c.rounds.map((r) => {
                  if (r.number !== c.currentRound) return r;
                  return {
                    ...r,
                    groups: r.groups.map((g) => {
                      if (g.id !== groupId) return g;
                      return {
                        ...g,
                        players: g.players.map((p) => {
                          if (p.id !== playerId) return p;
                          const newScores = [...p.scores];
                          newScores[hole - 1] = strokes;
                          return { ...p, scores: newScores };
                        }),
                      };
                    }),
                  };
                }),
              };
            }
            // Legacy: update groups directly
            return {
              ...c,
              groups: c.groups.map((g) => {
                if (g.id !== groupId) return g;
                return {
                  ...g,
                  players: g.players.map((p) => {
                    if (p.id !== playerId) return p;
                    const newScores = [...p.scores];
                    newScores[hole - 1] = strokes;
                    return { ...p, scores: newScores };
                  }),
                };
              }),
            };
          }),
        }));
        // Sync to Supabase
        if (roundId) {
          syncScore(contestId, roundId, playerId, hole, strokes, roundNumber, onlineEdit).catch(err =>
            console.error('Failed to sync score:', err)
          );
        }
      },

      importScores: (contestId, groupId, playerScores) => {
        assertNoEndInProgress(contestId);
        const contest = get().contests.find(c => c.id === contestId);
        if (!contest) throw new Error("Contest not found");
        const round = contest.isTournament ? contest.rounds?.find(r => r.number === contest.currentRound) : undefined;
        if (contest.isTournament && !round) throw new Error("Active round not found");
        const group = (round?.groups ?? contest.groups).find(g => g.id === groupId);
        if (!group || !Array.isArray(playerScores) || !playerScores.length) throw new Error("Invalid import group or batch");
        if (!(round?.course ?? contest.course).holes.every((h, i) => h.num === i + 1)) throw new Error("Course hole mapping requires manual entry");
        if(contest.status==="completed")throw new Error("Completed scorecards are locked");
        if(contest.gameConfig?.rulesVersion===1 && contest.games.some(g=>g==="alternate_shot"||g==="chapman"))throw new Error("Enter one canonical team card in live scoring; individual scan cards are incompatible");
        const ids = new Set<string>();
        const validated = playerScores.map(p => {
          if (!p || ids.has(p.playerId) || group.players.filter(cp => cp.id === p.playerId).length !== 1) throw new Error("Import requires unique explicit player matches");
          ids.add(p.playerId);
          return { playerId: p.playerId, scores: completeScores(p.scores, (round?.course ?? contest.course).holes.length, p.source) };
        });
        if (usesOnlineScoreLedger(contest)) validated.forEach(p => p.scores.forEach(validateSharedScanScore));
        const groups = (round?.groups ?? contest.groups).map(g => g.id !== groupId ? g : ({ ...g, players: g.players.map(p => {
          const imported = validated.find(v => v.playerId === p.id);
          return imported ? { ...p, scores: imported.scores } : p;
        }) }));
        for(const imported of validated) imported.scores.forEach((n,i)=>validateScoreWrite(contest,groupId,imported.playerId,i+1,n));
        const tracking = tracksOnlineEdits(contestId);
        const onlineEdits = { ...contest.onlineEdits };
        if (tracking) for (const imported of validated) imported.scores.forEach((strokes, i) => {
          onlineEdits[JSON.stringify([round?.id ?? contest.id, imported.playerId, i + 1])] = { token: require('expo-crypto').randomUUID(), strokes, ...(contest.onlineResumeGeneration ? { resumedAt: contest.onlineResumeGeneration } : {}) };
        });
        set(state => ({ contests: state.contests.map(c => c.id !== contestId ? c : round ?
          { ...c, ...(tracking ? { onlineEdits } : {}), rounds: c.rounds!.map(r => r.id === round.id ? { ...r, groups } : r) } : { ...c, ...(tracking ? { onlineEdits } : {}), groups }) }));
      },

      applyReviewedPartialImport: (contestId, roundId, groupId, patch) => {
        assertNoEndInProgress(contestId);
        const saved = get().contests.find(c => c.id === contestId);
        if (!saved) throw new Error("Contest not found");
        const event = useOnlineStore.getState().events[contestId];
        const shared = usesOnlineScoreLedger(saved);
        const contest: Contest = event ? require('../services/scorecard-overlay').overlayScorecard(saved, event.snapshot) : saved;
        let round: RoundInfo | undefined;
        if (contest.isTournament) {
          round = contest.rounds?.find(r => r.id === roundId);
          if (!round || round.number !== contest.currentRound) throw new Error("Reviewed import round is no longer active");
        } else if (roundId !== null) {
          throw new Error("Reviewed import round does not match contest context");
        }
        const groups = round?.groups ?? contest.groups;
        const group = groups.find(g => g.id === groupId);
        const course = round?.course ?? contest.course;
        if (!group || !Array.isArray(patch)) throw new Error("Invalid reviewed import group or patch");
        if (contest.status === "completed") throw new Error("Completed scorecards are locked");
        if (![9, 18].includes(course.holes.length) || course.holes.some(h => !Number.isInteger(h.num) || h.num < 1 || h.num > 18) ||
            new Set(course.holes.map(h => h.num)).size !== course.holes.length) throw new Error("Course hole mapping requires manual entry");

        const localRound = round?.id ?? contest.id;
        const seen = new Set<string>();
        const cells = patch.map(cell => {
          if (!cell || typeof cell.playerId !== "string" || !cell.playerId || !Number.isInteger(cell.hole) ||
              typeof cell.strokes !== "number" || !Number.isSafeInteger(cell.strokes) || cell.strokes < 1 || cell.strokes > 99) {
            throw new Error("Invalid reviewed import cell");
          }
          const playerMatches = group.players.filter(p => p.id === cell.playerId);
          const holeIndex = course.holes.findIndex(h => h.num === cell.hole);
          if (playerMatches.length !== 1 || holeIndex < 0) throw new Error("Reviewed import cell is outside the selected group or course");
          const key = JSON.stringify([cell.playerId, cell.hole]);
          if (seen.has(key)) throw new Error("Reviewed import patch contains duplicate cells");
          seen.add(key);
          const player = playerMatches[0];
          const existing = player.scores[holeIndex];
          if (shared) validateSharedScanScore(cell.strokes);
          if (existing !== undefined && existing !== null && existing !== 0 && existing !== cell.strokes) {
            throw new Error("Reviewed import conflicts with an existing score");
          }
          validateScoreWrite(contest, groupId, cell.playerId, holeIndex + 1, cell.strokes);
          return { playerId: cell.playerId, holeIndex, strokes: cell.strokes, changed: existing !== cell.strokes,
            localCell: JSON.stringify([localRound, cell.playerId, holeIndex + 1]) };
        });
        const changes = cells.filter(cell => cell.changed);
        if (!changes.length) return;
        const originalGroup = (round ? saved.rounds?.find(r => r.id === round.id)?.groups : saved.groups)?.find(g => g.id === groupId);
        const commit = (edits?: Contest['onlineEdits']) => set(state => ({ contests: state.contests.map(c => {
          if (c.id !== contestId || c.status !== 'active' || c.onlineResumeGeneration !== contest.onlineResumeGeneration) return c;
          const target = round ? c.rounds?.find(r => r.id === round.id) : undefined;
          if (round && !target) return c;
          const onlineEdits = { ...c.onlineEdits };
          const updatedGroups = (target?.groups ?? c.groups).map(g => g.id !== groupId ? g : ({
            ...g, players: g.players.map(p => {
              const original = originalGroup?.players.find(before => before.id === p.id);
              const updates = changes.filter(cell => cell.playerId === p.id &&
                p.scores[cell.holeIndex] === original?.scores[cell.holeIndex] &&
                c.onlineEdits?.[cell.localCell]?.token === saved.onlineEdits?.[cell.localCell]?.token);
              if (!updates.length) return p;
              const scores = [...p.scores];
              for (const cell of updates) {
                scores[cell.holeIndex] = cell.strokes;
                if (edits?.[cell.localCell]) onlineEdits[cell.localCell] = edits[cell.localCell];
              }
              return { ...p, scores };
            }),
          }));
          return { ...c, ...(edits ? { onlineEdits } : {}), ...(target
            ? { rounds: c.rounds!.map(r => r.id === target.id ? { ...r, groups: updatedGroups } : r) }
            : { groups: updatedGroups }) };
        }) }));
        if (!shared) { commit(); return; }
        const actor = useAuthStore.getState().session?.user.id;
        if (!actor) throw Error('Shared scan: Sign in again and refresh the shared scorecard.');
        const online: typeof import('../services/cross-device') = require('../services/cross-device');
        const { reviewedScoreWrites }: typeof import('../services/reviewed-score-sync') = require('../services/reviewed-score-sync');
        const plan = reviewedScoreWrites(contest, localRound, changes, event,
          online.onlineEnabled, require('expo-crypto').randomUUID);
        return online.queueReviewedScores(actor, plan.scores, () => {
          if (useAuthStore.getState().session?.user.id === actor) commit(plan.edits);
        });
      },

      endRoundEarly: id => changeRoundLifecycle(id, 'end', get, set),
      resumeRound: (id, expectedEndedAt) => changeRoundLifecycle(id, 'resume', get, set, expectedEndedAt),

      completeContest: (id) => {
        assertNoEndInProgress(id);
        const round = get().contests.find(c => c.id === id);
        if (round?.completionReason === 'ended_early') throw new Error("This round has already ended.");
        if (!round) throw new Error('Round not found.');
        if (round.status === 'completed') return;
        if (require('../engine/contest-results').hasUnsettledRoundInputs(round))
          throw new Error("Confirm every score and required side-game input before completing.");
        if (!lifecycle().mayFinalizeOnDevice(round, endActor(id)))
          throw new Error("Only the organizer can finalize. For shared tournaments, submit group cards in Online sync.");
        const completed: Contest = { ...round, status: "completed" };
        set(state => ({ contests: state.contests.map(c => c.id === id ? completed : c) }));
        // Gap 2 (AUG-744): a finished round must reach Supabase so activation (first_round_finishes)
        // counts it, even when Live Share was never toggled. Enqueue a one-shot completed snapshot for
        // an authenticated, non-anonymous owner (same guard as the organize path above). The Live Share
        // on-path already republishes via the subscribe below when liveShareEnabled, so fill only the
        // off-path here to avoid a double publish. Offline/RPC failures are swallowed like that path;
        // local scoring is unaffected.
        if (completed.liveShareEnabled) return;
        const auth = useAuthStore.getState();
        if (!REAL_AUTH_CONFIGURED || !auth.session || auth.isAnonymous || !/^[0-9a-f-]{36}$/i.test(auth.user?.id || "")) return;
        const expectedActorId = auth.user?.id ?? auth.remoteUserId ?? null;
        void import('../services/live-share').then(m => m.publishSnapshot(completed, expectedActorId)).catch(() => {});
      },

      updateAuxiliaryData: (contestId, gameKey, hole, data, groupId) =>
        set((state) => ({
          contests: state.contests.map((c) => {
            if (c.id !== contestId) return c;
            assertNoEndInProgress(contestId);
            if(c.status==="completed") throw new Error("Completed contest inputs are locked");
            const round=c.isTournament?c.rounds?.find(r=>r.number===c.currentRound):undefined;
            const groups=round?.groups??c.groups;
            const target=groupId??(groups.length===1?groups[0].id:undefined);
            if(!target || !groups.some(g=>g.id===target)) throw new Error("Choose the input group");
            validateAuxiliaryWrite(c,target,gameKey,hole,data);
            const key=scopeKey(round?.id,target);
            const existing = c.auxiliaryByScope?.[key] || (!c.isTournament && c.groups.length===1?c.auxiliaryData:{}) || {};
            const gameData = existing[gameKey] || {};
            return {
              ...c,
              auxiliaryByScope: {...c.auxiliaryByScope,[key]:{...existing,[gameKey]:{...gameData,[hole]:data}}},
            };
          }),
        })),

      setCurrentRound: (contestId, roundNumber) => {
        assertNoEndInProgress(contestId);
        if (get().contests.find(c => c.id === contestId)?.completionReason === 'ended_early')
          throw new Error("This ended round is locked.");
        set((state) => ({
          contests: state.contests.map((c) =>
            c.id === contestId ? { ...c, currentRound: roundNumber } : c
          ),
        }));
        // Sync to Supabase
        syncContestTournamentMeta(contestId, true, roundNumber).catch(err => 
          console.error('Failed to sync current round:', err)
        );
      },

      addRound: (contestId, roundName) => {
        let newRound: RoundInfo | null = null;
        set((state) => ({
          contests: state.contests.map((c) => {
            if (c.id !== contestId) return c;
            assertNoEndInProgress(contestId);
            if(c.status==="completed")throw new Error("Completed contests are locked");
            const rounds:RoundInfo[] = c.rounds?.length?c.rounds:[{id:generateId(),number:1,name:"Round 1",course:c.course,groups:c.groups}];
            const newRoundNumber = rounds.length + 1;
            const allPlayers = c.groups.flatMap((g) => g.players);
            // Create initial groups for new round with all players in one group
            const newGroups: ContestGroup[] = [{
              id: generateId(),
              name: `Group 1`,
              players: allPlayers.map(p => ({
                ...p,
                scores: new Array(c.course.holes.length).fill(0),
              })),
            }];
            newRound = {
              id: generateId(),
              number: newRoundNumber,
              name: roundName || `Round ${newRoundNumber}`,
              date: new Date().toISOString().split('T')[0],
              groups: newGroups,
            };
            const auxiliaryByScope={...c.auxiliaryByScope};
            if(!c.rounds?.length)for(const group of c.groups){const previous=c.auxiliaryByScope?.[scopeKey(undefined,group.id)]??(c.groups.length===1?c.auxiliaryData:undefined);if(previous)auxiliaryByScope[scopeKey(rounds[0].id,group.id)]=previous;}
            const next={...c,eventKind:"tournament" as const,isTournament:true,rounds:[...rounds,newRound],currentRound:newRoundNumber,auxiliaryByScope};
            validateHostContest(next);return next;
          }),
        }));
        // Sync to Supabase
        if (newRound) {
          syncRound(contestId, newRound).catch(err =>
            console.error('Failed to sync new round:', err)
          );
        }
      },

      updateRoundGroups: (contestId, roundNumber, groups) => {
        assertNoEndInProgress(contestId);
        let roundId: string | null = useOnlineStore.getState().events[contestId]?.snapshot.protocol === 1 ? contestId : null;
        let syncedRoundNumber: number | null = null;
        set((state) => ({
          contests: state.contests.map((c) => {
            if (c.id !== contestId || !c.rounds) return c;
            const targetRound = c.rounds.find(r => r.number === roundNumber);
            if (targetRound) {
              roundId = targetRound.id;
              syncedRoundNumber = targetRound.number;
            }
            if(c.status==="completed" || targetRound?.groups.some(g=>g.players.some(p=>p.scores.some(n=>n>0))) || Object.keys(c.auxiliaryByScope??{}).some(key=>key.startsWith(`${targetRound?.id}/`)))throw new Error("Started round rosters and inputs are locked");
            const next={...c,rounds:c.rounds.map(r=>r.number===roundNumber?{...r,groups}:r)};
            validateHostContest(next);return next;
          }),
        }));
        // Sync to Supabase
        if (roundId) {
          syncRoundGroups(contestId, roundId, groups, syncedRoundNumber ?? roundNumber).catch(err =>
            console.error('Failed to sync round groups:', err)
          );
        }
      },

      copyRoundGroups: (contestId, fromRound, toRound) =>
        set((state) => ({
          contests: state.contests.map((c) => {
            if (c.id !== contestId || !c.rounds) return c;
            const sourceRound = c.rounds.find((r) => r.number === fromRound);
            if (!sourceRound) return c;
            const target=c.rounds.find(r=>r.number===toRound);
            if(c.status==="completed" || target?.groups.some(g=>g.players.some(p=>p.scores.some(n=>n>0))) || Object.keys(c.auxiliaryByScope??{}).some(key=>key.startsWith(`${target?.id}/`)))throw new Error("Cannot overwrite a started round");
            validateHostContest(c);
            return {
              ...c,
              rounds: c.rounds.map((r) => {
                if (r.number !== toRound) return r;
                // Copy group structure but reset scores
                return {
                  ...r,
                  groups: sourceRound.groups.map((g) => ({
                    ...g,
                    id: generateId(), // New group ID
                    players: g.players.map((p) => ({
                      ...p,
                      scores: new Array(c.course.holes.length).fill(0),
                    })),
                  })),
                };
              }),
            };
          }),
        })),

      resetAll: () => set({ contests: [], activeContestId: null }),
    }),
    {
      name: CONTEST_STORAGE_KEY,
      storage: createJSONStorage(() => createGatedStorage(AsyncStorage)),
    }
  )
);

const transportWrites = new Map<string, Promise<void>>();

/** Persist the attempt before transport. A crash after a remote commit must not turn a shared round into a private one. */
export async function rememberRoundTransport(id: string, transport: 'onlineSharingAttempted' | 'watchSharingAttempted') {
  assertNoEndInProgress(id);
  const contest = useContestStore.getState().contests.find(c => c.id === id);
  if (!contest) throw new Error("This round is no longer on this device.");
  if (contest.completionReason === 'ended_early') throw new Error("This round has already ended.");
  const key = JSON.stringify([id, transport]);
  const existing = transportWrites.get(key);
  if (existing) return existing;
  if (contest[transport]) return;
  const write = Promise.resolve(useContestStore.setState(state => ({
    contests: state.contests.map(c => c.id === id ? { ...c, [transport]: true } : c),
  }))).then(() => {});
  transportWrites.set(key, write);
  try {
    await write;
  } catch (error) {
    // No caller can reach the network before this write. Let a later attempt persist the flag again.
    await useContestStore.setState(state => ({ contests: state.contests.map(c => c.id === id ? { ...c, [transport]: false } : c) }));
    throw error;
  } finally {
    transportWrites.delete(key);
  }
}

// Create a realistic sample contest for first-time users
export function createSampleContest(): Contest {
  const players = [
    {
      id: generateId(),
      name: "Mike T.",
      handicap: 8,
      team: null as string | null,
      scores: [4, 5, 4, 3, 5, 3, 4, 5, 4, 4, 4, 3, 5, 4, 5, 3, 4, 4], // 75
    },
    {
      id: generateId(),
      name: "Dave R.",
      handicap: 15,
      team: null as string | null,
      scores: [5, 6, 4, 4, 5, 3, 5, 5, 5, 5, 5, 3, 6, 5, 5, 4, 4, 5], // 84
    },
    {
      id: generateId(),
      name: "Chris L.",
      handicap: 12,
      team: null as string | null,
      scores: [4, 5, 5, 3, 4, 4, 5, 5, 4, 5, 4, 3, 5, 5, 6, 3, 4, 4], // 78
    },
    {
      id: generateId(),
      name: "Jake P.",
      handicap: 20,
      team: null as string | null,
      scores: [5, 6, 5, 4, 5, 4, 5, 6, 5, 5, 5, 4, 6, 5, 6, 4, 5, 5], // 88 -> mid 80s range
    },
  ];

  const group: ContestGroup = {
    id: generateId(),
    name: "Group 1",
    players,
  };

  return {
    id: generateId(),
    name: "Sample Round",
    isDemo: true,
    course: defaultCourse("Pine Valley GC"),
    status: "completed",
    betUnit: 5,
    hasTeams: false,
    groups: [group],
    games: ["stroke_play", "skins", "nassau"],
    createdAt: new Date().toISOString(),
  };
}

// Helper to generate unique IDs
export function generateId(): string {
  return `${Date.now()}-${Math.random().toString(36).substring(2, 9)}`;
}

/**
 * AUG-1151: rounds for a multi-day contest created in the New Contest wizard.
 * Round 1 uses the configured groups as-is, the same way addRound seeds round 1
 * from contest.groups. Later rounds keep the host's grouping and player IDs, but
 * get fresh group IDs and fresh score arrays, so no two rounds share a group or
 * a score array. addRound puts everyone in one group because it runs mid-event;
 * the wizard instead keeps the grouping the host just set up.
 * Returns undefined for fewer than 2 rounds (a single-round contest is unchanged).
 */
export function buildTournamentRounds(
  groups: ContestGroup[],
  course: Course,
  roundCount: number,
  makeId: () => string = generateId,
): RoundInfo[] | undefined {
  if (!Number.isInteger(roundCount) || roundCount < 2) return undefined;
  return Array.from({ length: roundCount }, (_, i) => ({
    id: makeId(),
    number: i + 1,
    name: `Round ${i + 1}`,
    course,
    groups: i === 0 ? groups : groups.map((g) => ({
      ...g,
      id: makeId(),
      players: g.players.map((p) => ({ ...p, scores: new Array(course.holes.length).fill(0) })),
    })),
  }));
}

// Default course template (par 72)
export function defaultCourse(name: string = "My Course"): Course {
  const defaultHoles: HoleInfo[] = [
    { num: 1, par: 4, hcp: 7, yards: 400 },
    { num: 2, par: 5, hcp: 13, yards: 520 },
    { num: 3, par: 4, hcp: 5, yards: 380 },
    { num: 4, par: 3, hcp: 11, yards: 180 },
    { num: 5, par: 4, hcp: 1, yards: 440 },
    { num: 6, par: 3, hcp: 15, yards: 170 },
    { num: 7, par: 4, hcp: 9, yards: 420 },
    { num: 8, par: 5, hcp: 3, yards: 540 },
    { num: 9, par: 4, hcp: 17, yards: 400 },
    { num: 10, par: 4, hcp: 8, yards: 420 },
    { num: 11, par: 4, hcp: 4, yards: 450 },
    { num: 12, par: 3, hcp: 12, yards: 160 },
    { num: 13, par: 5, hcp: 14, yards: 510 },
    { num: 14, par: 4, hcp: 2, yards: 430 },
    { num: 15, par: 5, hcp: 16, yards: 520 },
    { num: 16, par: 3, hcp: 6, yards: 175 },
    { num: 17, par: 4, hcp: 10, yards: 410 },
    { num: 18, par: 4, hcp: 18, yards: 440 },
  ];
  return { name, holes: defaultHoles };
}

// Helper: Get the active groups for a contest (tournament-aware)
export function getActiveGroups(contest: Contest): ContestGroup[] {
  if (contest.isTournament && contest.rounds && contest.currentRound) {
    const currentRound = contest.rounds.find((r) => r.number === contest.currentRound);
    return currentRound?.groups || [];
  }
  return contest.groups;
}

// Helper: Get all players across all rounds for tournament leaderboard
export function getTournamentPlayers(contest: Contest): Player[] {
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

// Serialize updates so older score snapshots cannot overtake newer ones.
useContestStore.subscribe((state, previous) => {
  for (const contest of state.contests) {
    const before = previous.contests.find(c => c.id === contest.id);
    if (contest.resumedAt && before?.resumedAt !== contest.resumedAt) continue;
    if (before?.liveShareEnabled && !before.watchSharingAttempted && contest.watchSharingAttempted) continue;
    if (contest.liveShareEnabled && contest.completionReason !== 'ended_early' && contest !== before) {
      const auth = useAuthStore.getState();
      const expectedActorId = auth.user?.id ?? auth.remoteUserId ?? null;
      void import('../services/live-share').then(m => m.publishSnapshot(contest, expectedActorId)).catch(() => {
        // Local scoring remains available. Organizer can retry with Share.
      });
    }
  }
});

/** Release only the edit represented by a settled outbox entry, never a successor. */
export function settleOnlineEdit(contestId: string, token: string) {
  useContestStore.setState(state => ({ contests: state.contests.map(c => c.id !== contestId ? c : {
    ...c, onlineEdits: Object.fromEntries(Object.entries(c.onlineEdits ?? {}).filter(([, edit]) => edit.token !== token)),
  }) }));
}

export function retainOnlineEdit(contestId: string, key: string, token: string, strokes: number) {
  useContestStore.setState(state => ({ contests: state.contests.map(c => c.id !== contestId || c.onlineEdits?.[key] ? c : {
    ...c, onlineEdits: { ...c.onlineEdits, [key]: { token, strokes } },
  }) }));
}

/** Replayable metadata transaction: hydrate first and acknowledge only durable persistence. */
export async function applyOnlineSettlement(
  removed: { contestId: string; token: string }[],
  retained?: { contestId: string; key: string; token: string; strokes: number },
): Promise<void> {
  if (!useContestStore.persist.hasHydrated()) {
    await new Promise<void>(resolve => {
      const unsubscribe = useContestStore.persist.onFinishHydration(() => { unsubscribe(); resolve(); });
      if (useContestStore.persist.hasHydrated()) { unsubscribe(); resolve(); }
    });
  }
  // Zustand persist returns storage.setItem's promise at runtime, though StoreApi types
  // setState as void. Await that exact write, including rejection, before clearing recovery.
  const write = useContestStore.setState(state => ({ contests: state.contests.map(c => {
    const tokens = new Set(removed.filter(e => e.contestId === c.id).map(e => e.token));
    const edits = Object.fromEntries(Object.entries(c.onlineEdits ?? {}).filter(([, edit]) => !tokens.has(edit.token)));
    if (retained?.contestId === c.id && !edits[retained.key]) {
      edits[retained.key] = { token: retained.token, strokes: retained.strokes };
    }
    return tokens.size || retained?.contestId === c.id ? { ...c, onlineEdits: edits } : c;
  }) })) as unknown as Promise<void>;
  await write;
}
