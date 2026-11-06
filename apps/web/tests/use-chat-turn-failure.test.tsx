import { renderHook } from "@testing-library/react";
import type { UIMessage } from "ai";
import { describe, expect, it, vi } from "vitest";
import type { Id } from "../../../convex/_generated/dataModel";
import {
	resolveChatTurnRetry,
	useChatTurnFailure,
} from "../src/hooks/use-chat-turn-failure";
import { ChatSendUnconfirmedError } from "../src/lib/resumable-chat-transport";
import type { UnconfirmedChatSubmission } from "../src/lib/unconfirmed-chat-submissions";

const backend = vi.hoisted(() => ({
	latestRunError: null as string | null,
}));
vi.mock("convex/react", () => ({
	useConvex: () => ({
		connectionState: () => ({ isWebSocketConnected: true }),
		subscribeToConnectionState: () => () => undefined,
	}),
	useQuery: () => backend.latestRunError,
}));

const message = (id: string, role: UIMessage["role"]): UIMessage => ({
	id,
	parts: [{ type: "text", text: id }],
	role,
});
const unconfirmed = new ChatSendUnconfirmedError("Something went wrong.", null);
const storedSubmission = (messageId: string): UnconfirmedChatSubmission => ({
	createdAt: 1,
	input: {
		filesJson: "[]",
		messageId,
		requestBodyJson: "{}",
		text: messageId,
	},
	message: {
		files: [],
		metadata: undefined,
		requestBody: {} as UnconfirmedChatSubmission["message"]["requestBody"],
		text: messageId,
	},
});

describe("resolveChatTurnRetry", () => {
	it("re-sends the unconfirmed messages themselves, never a newer draft", () => {
		const submission = storedSubmission("message-a");
		expect(
			resolveChatTurnRetry({
				error: undefined,
				lastMessage: message("message-a", "user"),
				lastRequest: null,
				unconfirmedSubmission: submission,
			}),
		).toEqual({ kind: "resubmit" });
	});

	it("repeats an unconfirmed regenerate for the same answer, not the latest one", () => {
		expect(
			resolveChatTurnRetry({
				error: unconfirmed,
				lastMessage: message("assistant-latest", "assistant"),
				lastRequest: { kind: "regenerate", assistantMessageId: "assistant-1" },
				unconfirmedSubmission: undefined,
			}),
		).toEqual({ kind: "regenerate", assistantMessageId: "assistant-1" });
	});

	it("regenerates the failed answer of an accepted turn", () => {
		expect(
			resolveChatTurnRetry({
				error: new Error("stream broke"),
				lastMessage: message("assistant-1", "assistant"),
				lastRequest: null,
				unconfirmedSubmission: undefined,
			}),
		).toEqual({ kind: "regenerate", assistantMessageId: "assistant-1" });
	});
});

describe("useChatTurnFailure", () => {
	it("shows no error for a turn stopped before any answer", () => {
		backend.latestRunError = null;
		const { result } = renderHook(() =>
			useChatTurnFailure({
				activeRun: null,
				chatId: "chat-1",
				clearError: vi.fn(),
				displayMessages: [message("message-a", "user")],
				error: undefined,
				hasActiveReply: false,
				hidesRunError: false,
				progress: null,
				unconfirmedSubmissions: [],
				workspaceId: "workspace-1" as Id<"workspaces">,
			}),
		);

		expect(result.current.error).toBeUndefined();
	});

	it("shows the durable run failure", () => {
		backend.latestRunError = "The response failed to finish. Please try again.";
		const { result } = renderHook(() =>
			useChatTurnFailure({
				activeRun: null,
				chatId: "chat-1",
				clearError: vi.fn(),
				displayMessages: [message("message-a", "user")],
				error: undefined,
				hasActiveReply: false,
				hidesRunError: false,
				progress: null,
				unconfirmedSubmissions: [],
				workspaceId: "workspace-1" as Id<"workspaces">,
			}),
		);

		expect(result.current.error?.message).toBe(
			"The response failed to finish. Please try again.",
		);
	});
});
