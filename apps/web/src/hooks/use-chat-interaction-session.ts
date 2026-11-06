import type { UIMessage } from "ai";
import * as React from "react";
import { normalizeChatMessages } from "@/lib/chat-message-state";
import type { ChatStopFence } from "@/lib/chat-request-coordinator";
import { removeChatMessageById } from "@/lib/chat-submit-session";
import { getMessagesBefore } from "@/lib/chat-thread";

type ScopedLocalOptimisticMessages = {
	chatId: string;
	messages: UIMessage[];
};

const EMPTY_MESSAGES: UIMessage[] = [];

export const useChatInteractionSession = ({
	chatId,
	setMessages,
}: {
	chatId: string;
	setMessages: (
		messages: UIMessage[] | ((messages: UIMessage[]) => UIMessage[]),
	) => void;
}) => {
	const [localOptimisticMessages, setLocalOptimisticMessages] =
		React.useState<ScopedLocalOptimisticMessages | null>(null);
	const [preparingRequestCount, setPreparingRequestCount] = React.useState(0);

	const preparations = React.useRef(new Map<AbortController, () => void>());
	const runPreparedRequest = React.useCallback(
		async <Result>(operation: (signal: AbortSignal) => Promise<Result>) => {
			const controller = new AbortController();
			const finish = () => {
				if (!preparations.current.delete(controller)) return;
				setPreparingRequestCount((count) => count - 1);
			};
			preparations.current.set(controller, finish);
			setPreparingRequestCount((count) => count + 1);
			try {
				return await operation(controller.signal);
			} finally {
				finish();
			}
		},
		[],
	);
	const cancelPreparedRequests = React.useCallback((fence: ChatStopFence) => {
		for (const [controller, finish] of preparations.current) {
			controller.abort(fence);
			finish();
		}
	}, []);

	const commitOptimisticMessage = React.useCallback(
		({ message }: { message: UIMessage }) => {
			setLocalOptimisticMessages((currentState) => ({
				chatId,
				messages: normalizeChatMessages([
					...(currentState?.chatId === chatId ? currentState.messages : []),
					message,
				]),
			}));
			setMessages((currentMessages) =>
				normalizeChatMessages([...currentMessages, message]),
			);
		},
		[chatId, setMessages],
	);

	const rollbackOptimisticMessage = React.useCallback(
		(messageId: string) => {
			setLocalOptimisticMessages((currentState) =>
				currentState?.chatId === chatId
					? {
							chatId,
							messages: removeChatMessageById(currentState.messages, messageId),
						}
					: currentState,
			);
			setMessages((currentMessages) =>
				removeChatMessageById(currentMessages, messageId),
			);
		},
		[chatId, setMessages],
	);

	const branchMessagesFrom = React.useCallback(
		({ messageId }: { messageId: string }) => {
			setMessages((currentMessages) =>
				normalizeChatMessages(getMessagesBefore(currentMessages, messageId)),
			);
			setLocalOptimisticMessages((currentState) =>
				currentState?.chatId === chatId
					? {
							chatId,
							messages: normalizeChatMessages(
								getMessagesBefore(currentState.messages, messageId),
							),
						}
					: currentState,
			);
		},
		[chatId, setMessages],
	);

	const currentOptimisticMessages =
		localOptimisticMessages?.chatId === chatId
			? localOptimisticMessages.messages
			: EMPTY_MESSAGES;
	return {
		cancelPreparedRequests,
		commitOptimisticMessage,
		isPreparingRequest: preparingRequestCount > 0,
		localOptimisticMessages: currentOptimisticMessages,
		latestSentMessageId:
			currentOptimisticMessages.findLast((message) => message.role === "user")
				?.id ?? null,
		rollbackOptimisticMessage,
		runPreparedRequest,
		branchMessagesFrom,
	};
};
