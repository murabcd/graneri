import {
	createEmptyLiveTranscriptState,
	createSystemAudioCaptureStatus,
	createTranscriptRecoveryStatus,
	type LiveTranscriptState,
	type SystemAudioCaptureStatus,
	type TranscriptRecoveryStatus,
	type TranscriptUtterance,
} from "@/lib/transcript";
import type { Id } from "../../../../convex/_generated/dataModel";

export type TranscriptionControllerError = {
	code:
		| "permission_denied"
		| "device_unavailable"
		| "connection_failed"
		| "configuration_failed"
		| "unknown";
	message: string;
};

export type TranscriptionControllerState = {
	autoStartKey: string | number | null;
	error: TranscriptionControllerError | null;
	isAvailable: boolean;
	isConnecting: boolean;
	isListening: boolean;
	liveTranscript: LiveTranscriptState;
	phase:
		| "idle"
		| "starting"
		| "listening"
		| "reconnecting"
		| "stopping"
		| "failed";
	recoveryStatus: TranscriptRecoveryStatus;
	scopeKey: string | null;
	systemAudioStatus: SystemAudioCaptureStatus;
	utterances: TranscriptUtterance[];
};

export const createInitialTranscriptionControllerState =
	(): TranscriptionControllerState => ({
		autoStartKey: null,
		error: null,
		isAvailable: false,
		isConnecting: false,
		isListening: false,
		liveTranscript: createEmptyLiveTranscriptState(),
		phase: "idle",
		recoveryStatus: createTranscriptRecoveryStatus(),
		scopeKey: null,
		systemAudioStatus: createSystemAudioCaptureStatus(),
		utterances: [],
	});

/**
 * A user-level capture is active from the first successful connection until
 * the session stops or fails. Transport reconnects and rollovers stay inside
 * one capture. While a stop is in flight the capture is "settling": it is no
 * longer live, but the runtime may still commit final utterances, so session
 * ownership must not change until the phase reaches idle or failed. Consumers
 * derive capture start/stop from this state rather than from transport-level
 * `isListening` toggles or runtime-specific patch events.
 */
export type TranscriptionCaptureActivity = "active" | "settling" | "inactive";

export const getTranscriptionCaptureActivity = ({
	phase,
}: Pick<
	TranscriptionControllerState,
	"phase"
>): TranscriptionCaptureActivity => {
	if (phase === "listening" || phase === "reconnecting") {
		return "active";
	}

	return phase === "stopping" ? "settling" : "inactive";
};

export const getTranscriptionCaptureActivityForScope = (
	state: Pick<TranscriptionControllerState, "phase" | "scopeKey">,
	scopeKey: string,
): TranscriptionCaptureActivity =>
	state.scopeKey === scopeKey
		? getTranscriptionCaptureActivity(state)
		: "inactive";

const NOTE_SCOPE_PREFIX = "note:";

export const getNoteTranscriptionScopeKey = (noteId: Id<"notes"> | null) =>
	`${NOTE_SCOPE_PREFIX}${noteId ?? "draft"}`;

export const isNoteTranscriptionScopeKey = (
	scopeKey: string | null,
): scopeKey is string => scopeKey?.startsWith(NOTE_SCOPE_PREFIX) ?? false;

export const getTranscriptionScopeNoteId = (
	scopeKey: string | null,
): Id<"notes"> | null => {
	if (!isNoteTranscriptionScopeKey(scopeKey)) {
		return null;
	}

	const scopedNoteId = scopeKey.slice(NOTE_SCOPE_PREFIX.length);
	if (!scopedNoteId || scopedNoteId === "draft") {
		return null;
	}

	return scopedNoteId as Id<"notes">;
};
