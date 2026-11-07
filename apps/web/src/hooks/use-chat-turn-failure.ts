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
import type { ChatTurnRequest } from "./use-workspace-chat-client";

type ChatTurnRetry =
	| Exclude<ChatTurnRequest, { kind: "submit" }>
	| { kind: "resubmit" };
type ChatTurnRetryByKind = { [Retry in ChatTurnRetry as Retry["kind"]]: Retry };

// One handler per retry kind, each given its own retry, so a new request kind
// is a new handler rather than another dispatch branch.
export type ChatTurnRetryHandlers = {
	[Kind in keyof ChatTurnRetryByKind]: (
		retry: ChatTurnRetryByKind[Kind],
	) => Promise<unknown>;
};

const runChatTurnRetry = <Kind extends keyof ChatTurnRetryByKind>(
	handlers: ChatTurnRetryHandlers,
	retry: ChatTurnRetryByKind[Kind] & { kind: Kind },
) => handlers[retry.kind](retry);

const getUnconfirmedSubmissionError = (count: number) =>
	new Error(
		count === 1 ? "Failed to send" : `${count} messages failed to send`,
	);

// Unconfirmed submissions are retried as themselves while one is the latest
// message: every one, oldest first, under its own id and request, never a
// newer draft. Any other unconfirmed request (regenerate, resend, a human
// decision, or a local tool continuation) repeats that request; a submission
// that is no longer the latest message has nothing left to retry. An accepted
// turn is the chat's latest (one run at a time): regenerate its partial or
// failed answer, or re-send its prompt when no answer was saved.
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
	if (error instanceof ChatSendUnconfirmedError)
		return lastRequest?.kind === "submit" ? null : lastRequest;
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
	readLastRequest,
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
	readLastRequest: () => ChatTurnRequest | null;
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

	const lastMessage = displayMessages.at(-1);
	const unconfirmedSubmission = unconfirmedSubmissions.find(
		(submission) => submission.input.messageId === lastMessage?.id,
	);
	const retryFailedTurn = React.useCallback(
		async (handlers: ChatTurnRetryHandlers) => {
			const retry = resolveChatTurnRetry({
				error,
				lastMessage,
				lastRequest: readLastRequest(),
				unconfirmedSubmission,
			});
			if (!retry) return;
			clearError();
			await runChatTurnRetry(handlers, retry);
		},
		[clearError, error, lastMessage, readLastRequest, unconfirmedSubmission],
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
		retryFailedTurn,
	};
};
