import * as React from "react";
import { toStoredChatMessages } from "@/lib/chat-snapshot";
import {
	resolveActiveAssistantMessageId,
	resolveLiveAssistantMessageId,
} from "@/lib/renderer-chat-session";
import { usePaginatedChatMessages } from "./use-paginated-chat-messages";

/** The live controller owns which saved body can safely be omitted. */
export const useRendererChatHistory = ({
	activeRun,
	chatId,
	controllerMessages,
	isStreaming,
	workspaceId,
}: Pick<
	Parameters<typeof resolveLiveAssistantMessageId>[0],
	"activeRun" | "controllerMessages" | "isStreaming"
> &
	Omit<Parameters<typeof usePaginatedChatMessages>[0], "liveMessageId">) => {
	const liveMessageId = resolveLiveAssistantMessageId({
		activeAssistantMessageId: resolveActiveAssistantMessageId({
			activeRun,
			controllerMessages,
			persistedMessages: [],
		}),
		activeRun,
		controllerMessages,
		isStreaming,
	});
	const { messages, ...history } = usePaginatedChatMessages({
		chatId,
		liveMessageId,
		workspaceId,
	});
	const persistedMessages = React.useMemo(
		() => toStoredChatMessages(messages),
		[messages],
	);
	return { ...history, persistedMessages };
};
