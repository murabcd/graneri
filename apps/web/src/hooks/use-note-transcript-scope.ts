import * as React from "react";
import {
	type TranscriptSessionRepository,
	useTranscriptSessionRepository,
} from "@/hooks/use-transcript-session-repository";
import { useTranscriptionSession } from "@/hooks/use-transcription-session";
import {
	getNoteTranscriptionScopeKey,
	getTranscriptionCaptureActivity,
	getTranscriptionCaptureActivityForScope,
	getTranscriptionScopeNoteId,
	isNoteTranscriptionScopeKey,
	type TranscriptionCaptureActivity,
	type TranscriptionControllerState,
} from "@/lib/transcription-session-types";
import type { Id } from "../../../../convex/_generated/dataModel";

type NoteTranscriptScope = {
	// Activity of the shared capture within this hook's capture scope. A live
	// or settling capture owns its scope, so route changes never move the
	// capture scope before a stop has committed its final utterances.
	captureActivity: TranscriptionCaptureActivity;
	captureScopeKey: string;
	captureScopeNoteId: Id<"notes"> | null;
	captureTranscriptDraftKey: string;
	captureTranscriptSessionRepository: TranscriptSessionRepository;
	currentNoteScopeKey: string;
	currentNoteTranscriptSessionRepository: TranscriptSessionRepository;
	effectiveCurrentNoteTranscriptSessionRepository: TranscriptSessionRepository;
	isCurrentNoteSpeechListening: boolean;
	isScopedTranscriptionSession: boolean;
	isSpeechListening: boolean;
	isViewingCaptureScope: boolean;
	resolvedCaptureScopeKey: string;
	setCaptureScopeKey: React.Dispatch<React.SetStateAction<string>>;
	transcriptionSession: TranscriptionControllerState;
};

export const useNoteTranscriptScope = ({
	noteId,
	shouldLoadStoredTranscriptHistory,
}: {
	noteId: Id<"notes"> | null;
	shouldLoadStoredTranscriptHistory: boolean;
}): NoteTranscriptScope => {
	const transcriptionSession = useTranscriptionSession();
	const resolvedCaptureScopeKey = getNoteTranscriptionScopeKey(noteId);
	// A mounting note joins an in-flight note capture instead of its own scope.
	const [captureScopeKey, setCaptureScopeKey] = React.useState(() =>
		getTranscriptionCaptureActivity(transcriptionSession) === "active" &&
		isNoteTranscriptionScopeKey(transcriptionSession.scopeKey)
			? transcriptionSession.scopeKey
			: resolvedCaptureScopeKey,
	);
	const captureScopeNoteId = getTranscriptionScopeNoteId(captureScopeKey);
	const captureActivity = getTranscriptionCaptureActivityForScope(
		transcriptionSession,
		captureScopeKey,
	);
	const isScopedTranscriptionSession =
		captureActivity !== "inactive" ||
		(transcriptionSession.scopeKey === captureScopeKey &&
			(transcriptionSession.isConnecting ||
				transcriptionSession.utterances.length > 0));
	const isViewingCaptureScope = resolvedCaptureScopeKey === captureScopeKey;
	const reusesCaptureTranscriptSessionRepository =
		noteId !== null && noteId === captureScopeNoteId;
	const captureTranscriptSessionRepository = useTranscriptSessionRepository(
		captureScopeNoteId,
		{
			shouldAutoLoadLatestTranscriptSession:
				isScopedTranscriptionSession ||
				(isViewingCaptureScope && shouldLoadStoredTranscriptHistory),
		},
	);
	const currentNoteTranscriptSessionRepository = useTranscriptSessionRepository(
		reusesCaptureTranscriptSessionRepository ? null : noteId,
		{
			shouldAutoLoadLatestTranscriptSession:
				!reusesCaptureTranscriptSessionRepository &&
				!isViewingCaptureScope &&
				shouldLoadStoredTranscriptHistory,
		},
	);

	return {
		captureActivity,
		captureScopeKey,
		captureScopeNoteId,
		captureTranscriptDraftKey: captureScopeKey,
		captureTranscriptSessionRepository,
		currentNoteScopeKey: resolvedCaptureScopeKey,
		currentNoteTranscriptSessionRepository,
		effectiveCurrentNoteTranscriptSessionRepository:
			reusesCaptureTranscriptSessionRepository
				? captureTranscriptSessionRepository
				: currentNoteTranscriptSessionRepository,
		// Speech listening means the user-level capture is live, including
		// transport reconnects and rollovers; it never toggles per transport.
		isCurrentNoteSpeechListening:
			getTranscriptionCaptureActivityForScope(
				transcriptionSession,
				resolvedCaptureScopeKey,
			) === "active",
		isScopedTranscriptionSession,
		isSpeechListening: captureActivity === "active",
		isViewingCaptureScope,
		resolvedCaptureScopeKey,
		setCaptureScopeKey,
		transcriptionSession,
	};
};
