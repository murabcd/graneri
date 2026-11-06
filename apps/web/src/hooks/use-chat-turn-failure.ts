import type { UIMessage } from "ai";
import { useQuery } from "convex/react";
import * as React from "react";
import type { AttachableAssistantRunQueryResult } from "@/lib/attachable-assistant-run";
import {
	ChatSendUnconfirmedError,
	type ChatStreamReconnectProgress,
} from "@/lib/resumable-chat-transport";
import type { UnconfirmedChatSubmission } from "@/lib/unconfirmed-chat-submissions";
import { api } from "../../../../convex/_generated/api";
import type { Id } from "../../../../convex/_generated/dataModel";
import { useChatReplyDelivery } from "./use-chat-reply-delivery";

// The regenerate or resend the session last sent, so one whose acceptance
// receipt never arrived is retried as itself. Submissions are owned durably
// by the unconfirmed submission store instead.
export type ChatTurnRequest =
	| { kind: "regenerate"; assistantMessageId: string }
	| { kind: "resend" };

type ChatTurnRetry = ChatTurnRequest | { kind: "resubmit" };

const getUnconfirmedSubmissionError = (count: number) =>
	new Error(
		count === 1 ? "Failed to send" : `${count} messages failed to send`,
	);

// Unconfirmed submissions are retried as themselves while one is the latest
// message: every one, oldest first, under its own id and request, never a
// newer draft. Another unconfirmed
// send repeats that request. An accepted turn is the chat's latest (one run at
// a time): regenerate its partial or failed answer, or re-send its prompt
// when no answer was saved.
export const resolveChatTurnRetry = ({
	error,
	lastMessage,
	lastRequest,
	unconfirmedSubmission,
}: {
	error: Error | undefined;
	lastMessage: UIMessage | undefined;
	lastRequest: ChatTurnRequest | null;
	unconfirmedSubmission: UnconfirmedChatSubmission | undefined;
}): ChatTurnRetry | null => {
	if (unconfirmedSubmission) return { kind: "resubmit" };
	if (error instanceof ChatSendUnconfirmedError) return lastRequest;
	if (lastMessage?.role === "assistant") {
		return { kind: "regenerate", assistantMessageId: lastMessage.id };
	}
	return lastMessage ? { kind: "resend" } : null;
};

// Owns why the latest turn failed and how Retry recovers it. A failure comes
// only from the transport or the durable run, never from the transcript's
// shape: a turn stopped before any text looks the same as a failed one.
export const useChatTurnFailure = ({
	activeRun,
	chatId,
	clearError,
	displayMessages,
	error,
	hasActiveReply,
	hidesRunError,
	progress,
	unconfirmedSubmissions,
	workspaceId,
}: {
	activeRun: AttachableAssistantRunQueryResult;
	chatId: string;
	clearError: () => void;
	displayMessages: UIMessage[];
	error: Error | undefined;
	hasActiveReply: boolean;
	// A pending request or branch replaces the failed run's turn.
	hidesRunError: boolean;
	progress: ChatStreamReconnectProgress | null;
	unconfirmedSubmissions: readonly UnconfirmedChatSubmission[];
	workspaceId: Id<"workspaces"> | null;
}) => {
	const persistedRunError = useQuery(
		api.assistantRuns.getLatestRunError,
		workspaceId ? { workspaceId, chatId } : "skip",
	);
	const runError = React.useMemo(
		() =>
			persistedRunError && !activeRun && !hidesRunError
				? new Error(persistedRunError)
				: undefined,
		[activeRun, hidesRunError, persistedRunError],
	);
	const delivery = useChatReplyDelivery({
		activeRun,
		clearError,
		error,
		hasActiveReply: hasActiveReply && !runError,
		progress,
		usesSyncStream: activeRun?.producer === "convex",
	});

	const lastRequestRef = React.useRef<ChatTurnRequest | null>(null);
	const recordRequest = React.useCallback((request: ChatTurnRequest) => {
		lastRequestRef.current = request;
	}, []);

	const lastMessage = displayMessages.at(-1);
	const unconfirmedSubmission = unconfirmedSubmissions.find(
		(submission) => submission.input.messageId === lastMessage?.id,
	);
	const retryFailedTurn = React.useCallback(
		async (actions: {
			regenerate: (input: { assistantMessageId: string }) => Promise<void>;
			resend: () => Promise<void>;
			resubmit: () => Promise<void>;
		}) => {
			const retry = resolveChatTurnRetry({
				error,
				lastMessage,
				lastRequest: lastRequestRef.current,
				unconfirmedSubmission,
			});
			if (!retry) return;
			clearError();
			if (retry.kind === "resubmit") await actions.resubmit();
			else if (retry.kind === "regenerate") await actions.regenerate(retry);
			else await actions.resend();
		},
		[clearError, error, lastMessage, unconfirmedSubmission],
	);

	const unconfirmedCount = unconfirmedSubmission
		? unconfirmedSubmissions.length
		: 0;
	const unconfirmedError = React.useMemo(
		() =>
			unconfirmedCount > 0
				? getUnconfirmedSubmissionError(unconfirmedCount)
				: undefined,
		[unconfirmedCount],
	);

	return {
		error: delivery.error ?? runError ?? unconfirmedError,
		reconnectState: delivery.reconnectState,
		recordRequest,
		retryFailedTurn,
	};
};
