import { createTranscriptBlocksTextFromUtterances } from "@workspace/ai/transcription";
import { ConvexError } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import { replaceTranscriptDocument } from "./transcriptDocument";

type TranscriptSessionState = Doc<"transcriptSessionStates">;
export type TranscriptSessionStatus = TranscriptSessionState["status"];
export type TranscriptRefinementStatus =
	TranscriptSessionState["refinementStatus"];
type TerminalTranscriptSessionStatus = Exclude<
	TranscriptSessionStatus,
	"capturing" | "stopping"
>;

/** Capture without a single utterance for this long has lost its producer. */
const STALE_CAPTURING_SESSION_MS = 6 * 60 * 60 * 1000;
/** Stopping only waits for the final utterance flush. */
const STALE_STOPPING_SESSION_MS = 60 * 60 * 1000;
const STALE_SESSION_BATCH_SIZE = 5;
/** Only the newest sessions of a note can still be active. */
const PRIOR_ACTIVE_SESSION_SCAN_LIMIT = 5;

export const listSessionUtterances = async (
	ctx: QueryCtx | MutationCtx,
	sessionId: Id<"transcriptSessions">,
) => {
	const utterances: Doc<"transcriptUtterances">[] = [];

	for await (const utterance of ctx.db
		.query("transcriptUtterances")
		.withIndex("by_sessionId_and_startedAt", (q) =>
			q.eq("sessionId", sessionId),
		)) {
		utterances.push(utterance);
	}

	return utterances;
};

export const createTranscriptText = (
	utterances: Doc<"transcriptUtterances">[],
) =>
	createTranscriptBlocksTextFromUtterances(
		utterances.map((utterance) => ({
			endedAt: utterance.endedAt,
			id: utterance.utteranceId,
			speaker: utterance.speaker,
			...(utterance.speakerName && { speakerName: utterance.speakerName }),
			startedAt: utterance.startedAt,
			text: utterance.text,
		})),
	);

export const getTranscriptSessionState = async (
	ctx: QueryCtx | MutationCtx,
	sessionId: Id<"transcriptSessions">,
) =>
	await ctx.db
		.query("transcriptSessionStates")
		.withIndex("by_sessionId", (q) => q.eq("sessionId", sessionId))
		.unique();

export const requireTranscriptSessionState = async (
	ctx: QueryCtx | MutationCtx,
	sessionId: Id<"transcriptSessions">,
) => {
	const state = await getTranscriptSessionState(ctx, sessionId);

	if (!state) {
		throw new ConvexError({
			code: "TRANSCRIPT_SESSION_STATE_NOT_FOUND",
			message: "Transcript session state not found.",
		});
	}

	return state;
};

/** A session still receives utterances while capturing or stopping. */
export const isActiveTranscriptSessionStatus = (
	status: TranscriptSessionStatus,
) => status === "capturing" || status === "stopping";

export const requireActiveTranscriptSession = (
	state: TranscriptSessionState,
) => {
	if (!isActiveTranscriptSessionStatus(state.status)) {
		throw new ConvexError({
			code: "TRANSCRIPT_SESSION_NOT_ACTIVE",
			message: "Transcript session is not active.",
		});
	}
};

/** Refinement rewrites a finished transcript, never a live capture. */
export const requireRefinableTranscriptSession = (
	state: TranscriptSessionState,
) => {
	if (isActiveTranscriptSessionStatus(state.status)) {
		throw new ConvexError({
			code: "TRANSCRIPT_SESSION_STILL_ACTIVE",
			message: "Transcript session is still capturing.",
		});
	}
};

const REFINEMENT_TRANSITIONS: Record<
	TranscriptRefinementStatus,
	ReadonlySet<TranscriptRefinementStatus>
> = {
	idle: new Set(["idle", "running"]),
	running: new Set(["running", "completed", "failed"]),
	completed: new Set(["completed", "running"]),
	failed: new Set(["failed", "running"]),
};

export const requireRefinementTransition = (
	state: TranscriptSessionState,
	status: TranscriptRefinementStatus,
	error: string | undefined,
) => {
	requireRefinableTranscriptSession(state);
	if (!REFINEMENT_TRANSITIONS[state.refinementStatus].has(status)) {
		throw new ConvexError({
			code: "INVALID_TRANSCRIPT_REFINEMENT_TRANSITION",
			message: `Transcript refinement cannot move from ${state.refinementStatus} to ${status}.`,
		});
	}
	if (error && status !== "failed") {
		throw new ConvexError({
			code: "INVALID_TRANSCRIPT_REFINEMENT_TRANSITION",
			message: "Only failed refinement can record an error.",
		});
	}
};

/** Moves a capturing session to stopping; repeated requests are no-ops. */
export const requestTranscriptSessionStop = async (
	ctx: MutationCtx,
	state: TranscriptSessionState,
	now: number,
) => {
	if (state.status === "stopping") {
		return;
	}
	if (state.status !== "capturing") {
		throw new ConvexError({
			code: "TRANSCRIPT_SESSION_NOT_CAPTURING",
			message: "Transcript session is not capturing.",
		});
	}
	await ctx.db.patch(state._id, { status: "stopping", updatedAt: now });
};

/**
 * The single terminal transition for an active session: freezes the canonical
 * transcript document from its utterances and records how capture ended.
 */
export const finalizeTranscriptSession = async (
	ctx: MutationCtx,
	session: Doc<"transcriptSessions">,
	state: TranscriptSessionState,
	status: TerminalTranscriptSessionStatus,
	now: number,
	extra: Pick<Partial<TranscriptSessionState>, "generatedNoteAt"> = {},
) => {
	requireActiveTranscriptSession(state);
	await replaceTranscriptDocument({
		ctx,
		noteId: session.noteId,
		ownerTokenIdentifier: session.ownerTokenIdentifier,
		sessionId: session._id,
		text: createTranscriptText(await listSessionUtterances(ctx, session._id)),
	});
	await ctx.db.patch(state._id, {
		...extra,
		status,
		endedAt: now,
		updatedAt: now,
	});
};

/** Keeps one active capture per note by finishing any earlier one. */
export const finalizePriorActiveSessions = async (
	ctx: MutationCtx,
	ownerTokenIdentifier: string,
	noteId: Id<"notes">,
	now: number,
) => {
	const sessions = await ctx.db
		.query("transcriptSessions")
		.withIndex("by_ownerTokenIdentifier_and_noteId_and_startedAt", (q) =>
			q.eq("ownerTokenIdentifier", ownerTokenIdentifier).eq("noteId", noteId),
		)
		.order("desc")
		.take(PRIOR_ACTIVE_SESSION_SCAN_LIMIT);
	for (const session of sessions) {
		const state = await getTranscriptSessionState(ctx, session._id);
		if (state && isActiveTranscriptSessionStatus(state.status)) {
			await finalizeTranscriptSession(ctx, session, state, "completed", now);
		}
	}
};

/**
 * Finishes one bounded batch of sessions whose capture producer disappeared
 * (for example a desktop crash). Captured utterances are kept and frozen into
 * the canonical transcript; `hasMore` asks the caller to continue the sweep.
 */
export const finalizeStaleTranscriptSessionBatch = async (
	ctx: MutationCtx,
	now: number,
) => {
	const batches = await Promise.all(
		(
			[
				["capturing", STALE_CAPTURING_SESSION_MS],
				["stopping", STALE_STOPPING_SESSION_MS],
			] as const
		).map(([status, staleAfterMs]) =>
			ctx.db
				.query("transcriptSessionStates")
				.withIndex("by_status_and_updatedAt", (q) =>
					q.eq("status", status).lt("updatedAt", now - staleAfterMs),
				)
				.take(STALE_SESSION_BATCH_SIZE),
		),
	);

	let finalized = 0;
	for (const state of batches.flat()) {
		const session = await ctx.db.get(state.sessionId);
		if (session) {
			await finalizeTranscriptSession(ctx, session, state, "completed", now);
		} else {
			// Orphaned state awaiting session cleanup has nothing to freeze.
			await ctx.db.patch(state._id, {
				status: "failed",
				endedAt: now,
				updatedAt: now,
			});
		}
		finalized += 1;
	}

	return {
		finalized,
		hasMore: batches.some((batch) => batch.length === STALE_SESSION_BATCH_SIZE),
	};
};
