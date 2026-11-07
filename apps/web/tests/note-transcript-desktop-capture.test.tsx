import { act, renderHook, waitFor } from "@testing-library/react";
import type * as DesktopPlatform from "@workspace/platform/desktop";
import type * as ConvexServer from "convex/server";
import type { FunctionReference } from "convex/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Id } from "../../../convex/_generated/dataModel";
import { useNoteTranscriptSession } from "../src/hooks/use-note-transcript-session";
import type { TranscriptUtterance } from "../src/lib/transcript";
import type { TranscriptionSessionEvent } from "../src/lib/transcription-session-store";
import {
	createInitialTranscriptionControllerState,
	type TranscriptionControllerState,
} from "../src/lib/transcription-session-types";

const noteId = "note-1" as Id<"notes">;
const sessionId = "session-1" as Id<"transcriptSessions">;
const finalUtterance: TranscriptUtterance = {
	endedAt: 2_000,
	id: "desktop:you:final",
	speaker: "you",
	startedAt: 1_000,
	text: "Last words before stopping.",
};

const desktopMocks = vi.hoisted(() => ({
	eventListener: null as ((event: TranscriptionSessionEvent) => void) | null,
	initialState: Promise.withResolvers<TranscriptionControllerState>(),
	stateListener: null as ((state: TranscriptionControllerState) => void) | null,
}));

const repositoryMocks = vi.hoisted(() => ({
	appendUtterance: vi.fn(),
	completeSession: vi.fn(),
	startSession: vi.fn(),
}));

vi.mock("@workspace/platform/desktop", async (importOriginal) => ({
	...(await importOriginal<typeof DesktopPlatform>()),
	getDesktopMeetingDetectionState: async () => null,
	getRequiredDesktopBridge: () => ({
		getTranscriptionSessionState: () => desktopMocks.initialState.promise,
		onTranscriptionSessionEvent: (
			listener: (event: TranscriptionSessionEvent) => void,
		) => {
			desktopMocks.eventListener = listener;
			return () => undefined;
		},
		onTranscriptionSessionState: (
			listener: (state: TranscriptionControllerState) => void,
		) => {
			desktopMocks.stateListener = listener;
			return () => undefined;
		},
	}),
	isDesktopPlatform: () => true,
	isDesktopRuntime: () => false,
	onDesktopMeetingDetectionState: () => () => undefined,
	supportsDesktopTranscriptionController: () => true,
}));

vi.mock("convex/react", async () => {
	const { getFunctionName } =
		await vi.importActual<typeof ConvexServer>("convex/server");
	const mutations = new Map<string, ReturnType<typeof vi.fn>>([
		["transcriptSessions:appendUtterance", repositoryMocks.appendUtterance],
		["transcriptSessions:completeSession", repositoryMocks.completeSession],
		["transcriptSessions:startSession", repositoryMocks.startSession],
	]);
	const getMutation = (name: string) => {
		const existingMutation = mutations.get(name);
		if (existingMutation) {
			return existingMutation;
		}

		const mutation = vi.fn(async () => null);
		mutations.set(name, mutation);
		return mutation;
	};
	const convex = { query: vi.fn(async () => null) };

	return {
		useConvex: () => convex,
		useMutation: (reference: FunctionReference<"mutation">) =>
			getMutation(getFunctionName(reference)),
		usePaginatedQuery: () => ({
			loadMore: vi.fn(),
			results: [],
			status: "Exhausted",
		}),
		useQuery: () => null,
	};
});

const emitDesktopState = (patch: Partial<TranscriptionControllerState>) => {
	act(() => {
		desktopMocks.stateListener?.({
			...createInitialTranscriptionControllerState(),
			isAvailable: true,
			scopeKey: `note:${noteId}`,
			...patch,
		});
	});
};

describe("desktop note transcript capture", () => {
	beforeEach(() => {
		repositoryMocks.appendUtterance.mockReset().mockResolvedValue(null);
		repositoryMocks.completeSession.mockReset().mockResolvedValue(null);
		repositoryMocks.startSession.mockReset().mockResolvedValue(sessionId);
	});

	it("derives one capture session from replaced desktop state across reconnects", async () => {
		const { result } = renderHook(() =>
			useNoteTranscriptSession({ calendarEventEndAt: null, noteId }),
		);
		await waitFor(() => expect(desktopMocks.stateListener).not.toBeNull());
		await act(async () => {
			desktopMocks.initialState.resolve(
				createInitialTranscriptionControllerState(),
			);
			await desktopMocks.initialState.promise;
		});

		emitDesktopState({ isListening: true, phase: "listening" });
		await waitFor(() =>
			expect(repositoryMocks.startSession).toHaveBeenCalledTimes(1),
		);
		expect(result.current.isSpeechListening).toBe(true);
		expect(result.current.transcriptStartedAt).not.toBeNull();

		emitDesktopState({
			isConnecting: true,
			isListening: false,
			phase: "reconnecting",
		});
		emitDesktopState({ isListening: true, phase: "listening" });
		expect(result.current.isSpeechListening).toBe(true);
		expect(repositoryMocks.completeSession).not.toHaveBeenCalled();
		expect(repositoryMocks.startSession).toHaveBeenCalledTimes(1);

		emitDesktopState({ phase: "stopping" });
		// The runtime commits the in-flight turn while stopping; it must reach
		// the still-open Convex session before that session is completed.
		act(() => {
			desktopMocks.eventListener?.({
				type: "session.utterance_committed",
				utterance: finalUtterance,
			});
		});
		expect(repositoryMocks.completeSession).not.toHaveBeenCalled();
		expect(repositoryMocks.appendUtterance).toHaveBeenCalledWith(
			expect.objectContaining({
				sessionId,
				utterance: expect.objectContaining({ utteranceId: finalUtterance.id }),
			}),
		);

		emitDesktopState({ phase: "idle" });
		await waitFor(() =>
			expect(repositoryMocks.completeSession).toHaveBeenCalledWith({
				sessionId,
			}),
		);
		expect(
			repositoryMocks.appendUtterance.mock.invocationCallOrder[0],
		).toBeLessThan(repositoryMocks.completeSession.mock.invocationCallOrder[0]);
		expect(result.current.isSpeechListening).toBe(false);
	});
});
