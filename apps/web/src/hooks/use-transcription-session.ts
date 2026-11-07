import { useSyncExternalStore } from "react";
import { transcriptionSessionManager } from "@/lib/transcription-session-manager";
import {
	getTranscriptionCaptureActivity,
	getTranscriptionScopeNoteId,
	type TranscriptionControllerState,
} from "@/lib/transcription-session-types";
import type { Id } from "../../../../convex/_generated/dataModel";

export const useTranscriptionSession = (): TranscriptionControllerState =>
	useSyncExternalStore(
		transcriptionSessionManager.store.subscribe,
		transcriptionSessionManager.store.getSnapshot,
		transcriptionSessionManager.store.getSnapshot,
	);

export const useRecordingNoteId = (): Id<"notes"> | null => {
	const transcriptionSession = useTranscriptionSession();

	return getTranscriptionCaptureActivity(transcriptionSession) === "active"
		? getTranscriptionScopeNoteId(transcriptionSession.scopeKey)
		: null;
};
