/**
 * Mid-round draft-session controller for AUG-348 / AUG-1135 (AUG-348e).
 * This module intentionally has no React, store, AsyncStorage/Supabase, or network imports:
 * the host screen owns persistence and identity, and passes both in explicitly.
 *
 * Wraps `buildPartialImport` with the session safety rules from AUG-348's Nov 2 draft-session
 * comments: same-account Back/Cancel keeps the draft, an account switch/sign-out clears it,
 * a stale reviewed-input callback cannot resurrect a superseded draft, a stale context blocks
 * confirm until the caller re-reviews, a blocked draft cannot confirm, and a repeated confirm
 * for an already-confirmed context never re-applies the write.
 */
import { buildPartialImport } from "./partial-import";
import type { PartialImportCell, PartialImportInput, PartialImportResult } from "./partial-import";

export interface PartialImportSessionContext {
  accountId: string;
  contestId: string;
  roundId: string | null;
  groupId: string;
}

export type PartialImportSessionState =
  | { status: "empty" }
  | { status: "draft"; context: PartialImportSessionContext; result: PartialImportResult }
  | { status: "confirmed"; context: PartialImportSessionContext; patch: readonly PartialImportCell[] };

function contextEquals(a: PartialImportSessionContext, b: PartialImportSessionContext): boolean {
  return a.accountId === b.accountId && a.contestId === b.contestId &&
    a.roundId === b.roundId && a.groupId === b.groupId;
}

/** Returns a copy of a result whose patch/blocker arrays and cells are never the internal
 * instances -- callers can mutate what they're handed without corrupting session state. */
function cloneResult(result: PartialImportResult): PartialImportResult {
  if (!result.ok) return { ok: false, blockers: [...result.blockers] };
  return { ok: true, complete: result.complete, patch: result.patch.map((cell) => ({ ...cell })) };
}

/** Returns a copy whose nested context, result and patch (if any) are never the internal
 * instances -- callers can mutate what they're handed without corrupting session state. */
function cloneState(state: PartialImportSessionState): PartialImportSessionState {
  if (state.status === "empty") return { status: "empty" };
  if (state.status === "draft") {
    return { status: "draft", context: { ...state.context }, result: cloneResult(state.result) };
  }
  return { status: "confirmed", context: { ...state.context }, patch: state.patch.map((cell) => ({ ...cell })) };
}

/** A token minted by `beginReview`; a later `completeReview` must present the exact token it got back. */
export type ReviewToken = number;

export class PartialImportSession {
  private accountId: string | null = null;
  private generation: ReviewToken = 0;
  private state: PartialImportSessionState = { status: "empty" };
  /** Identity of the draft currently in `state` (the token that produced it via `completeReview`). */
  private draftToken: ReviewToken | null = null;
  /** Draft tokens that have already had `apply` invoked, so a reentrant retry can't repeat it. */
  private appliedTokens: Set<ReviewToken> = new Set();
  private pending?: Promise<PartialImportSessionState>;

  get pendingSave(): Promise<PartialImportSessionState> | undefined {
    return this.pending;
  }

  getState(): PartialImportSessionState {
    return cloneState(this.state);
  }

  /**
   * Must be called whenever the host's active account identity changes (switch or sign-out).
   * A no-op when the account is unchanged, so Back/Cancel (which does not change account) never
   * reaches this and never clears the draft.
   */
  setAccount(accountId: string | null): void {
    if (accountId === this.accountId) return;
    this.accountId = accountId;
    this.generation += 1;
    this.state = { status: "empty" };
    this.draftToken = null;
    this.pending = undefined;
  }

  /**
   * Starts (or restarts) review for the given context under the current account and returns an
   * opaque token. Call this synchronously right before kicking off the (possibly async, host-owned)
   * OCR/review work; deliver the result back through `completeReview(token, ...)`.
   */
  beginReview(accountId: string, context: PartialImportSessionContext): ReviewToken {
    if (accountId !== this.accountId) throw new Error("Review belongs to a different account");
    if (accountId !== context.accountId) throw new Error("Review context does not match the reviewing account");
    if (this.pending) throw new Error("The reviewed scores are being saved");
    this.generation += 1;
    return this.generation;
  }

  /**
   * Delivers reviewed input for a prior `beginReview` token. A token superseded by a newer
   * `beginReview`, `setAccount`, `confirm`, or `discard` is silently dropped (returns null) --
   * it must never resurrect a stale or cleared draft. Also dropped: a context whose accountId
   * does not match the session's established account (the token alone is not proof of account --
   * a caller must not be able to smuggle another account's context in under a valid token).
   */
  completeReview(token: ReviewToken, context: PartialImportSessionContext, input: PartialImportInput): PartialImportSessionState | null {
    if (token !== this.generation) return null;
    if (context.accountId !== this.accountId) return null;
    const result = buildPartialImport(input);
    this.draftToken = token;
    this.state = { status: "draft", context: { ...context }, result };
    return cloneState(this.state);
  }

  /** True when there is a draft whose context exactly matches the caller's current context. */
  isCurrent(context: PartialImportSessionContext): boolean {
    return this.state.status === "draft" && contextEquals(this.state.context, context);
  }

  /**
   * Confirms the current draft for `context`, invoking `apply` with the reviewed patch exactly
   * once. Idempotent: if this context was already confirmed, returns the existing confirmed
   * state without calling `apply` again (repeated confirm/retry never duplicates a write) --
   * this holds even for a reentrant retry where `apply` itself started a new review via
   * `beginReview` (which bumps the generation but leaves the pending draft in place): the draft's
   * own token is marked applied before any retry can observe it, so a second confirm for the
   * same draft returns the current state without invoking `apply` again.
   * Throws rather than silently confirming when the account/context is stale or the draft is
   * blocked -- the caller must `setAccount`/re-review before confirm can proceed. Also throws
   * when `context.accountId` does not match the confirming account, even if `context` otherwise
   * matches the stored draft -- a caller cannot apply one account's draft under another's say.
   */
  confirm(
    accountId: string,
    context: PartialImportSessionContext,
    apply: (patch: readonly PartialImportCell[]) => unknown
  ): PartialImportSessionState | Promise<PartialImportSessionState> {
    if (accountId !== this.accountId) throw new Error("Confirm belongs to a different account");
    if (context.accountId !== accountId) throw new Error("Confirm context does not match the confirming account");
    if (this.state.status === "confirmed" && contextEquals(this.state.context, context)) {
      return cloneState(this.state);
    }
    if (this.state.status !== "draft") throw new Error("No reviewed draft to confirm");
    if (!contextEquals(this.state.context, context)) {
      throw new Error("Draft context is stale; re-run review before confirming");
    }
    if (!this.state.result.ok) throw new Error("Cannot confirm a draft with unresolved blockers");
    if (this.pending) return this.pending;
    const draftToken = this.draftToken;
    if (draftToken !== null && this.appliedTokens.has(draftToken)) {
      // apply() already ran for this exact draft (e.g. a reentrant beginReview mid-apply left
      // the draft in place while bumping the generation); a retry must not call it again.
      return cloneState(this.state);
    }
    // Mark the draft applied *before* invoking `apply`, not after: `apply` may itself call
    // `beginReview` and then reenter `confirm` synchronously for this same still-pending draft
    // (the generation bump alone doesn't clear `draftToken`). Marking after the call would let
    // that reentrant confirm see the token as not-yet-applied and invoke `apply` a second time.
    if (draftToken !== null) this.appliedTokens.add(draftToken);
    const patch = this.state.result.patch;
    const generationBeforeApply = this.generation;
    const finish = (): PartialImportSessionState => {
      if (this.generation === generationBeforeApply) {
        this.generation += 1;
        this.state = { status: "confirmed", context: { ...context }, patch };
        this.draftToken = null;
      }
      return cloneState(this.state);
    };
    const write = apply(patch);
    if (!(write instanceof Promise)) return finish();
    const pending = write.then(finish).finally(() => {
      if (this.pending === pending) this.pending = undefined;
    });
    if (this.generation === generationBeforeApply) this.pending = pending;
    return pending;
  }

  /** Explicit discard (user abandons the flow). Ordinary Back/Cancel must not call this. */
  discard(): void {
    this.generation += 1;
    this.state = { status: "empty" };
    this.draftToken = null;
    this.pending = undefined;
  }
}
