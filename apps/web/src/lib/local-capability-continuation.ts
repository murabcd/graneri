import type { Chat } from "@ai-sdk/react";
import { createCanonicalLocalFolderToolContinuation } from "@workspace/ai/local-folder-tool-contract";
import {
	decodeTrustedStoredUiMessage,
	type TrustedStoredUiMessageInput,
} from "@workspace/ai/ui-message-codec";
import type { UIMessage } from "ai";

type DurableHistoryAlignment = {
	assistantMessageId: string;
	chat: Pick<Chat<UIMessage>, "messages">;
	loadMessages: () => Promise<TrustedStoredUiMessageInput[]>;
};

// Replaces the renderer's copy of the chat, from its latest message saved at or
// before the assistant message the run continues, with saved history through
// that message. Older renderer history stays. Saved messages after it, such as
// accepted pending steer, stay owned by the server.
const spliceDurableHistory = ({
	assistantMessageId,
	messages,
	storedMessages,
}: {
	assistantMessageId: string;
	messages: UIMessage[];
	storedMessages: TrustedStoredUiMessageInput[];
}) => {
	const targetIndex = storedMessages.findIndex(
		(message) => message.id === assistantMessageId,
	);
	if (targetIndex < 0) {
		throw new Error("The continued assistant message is not in chat history.");
	}
	const storedIndexById = new Map(
		storedMessages
			.slice(0, targetIndex + 1)
			.map((message, index) => [message.id, index]),
	);
	// A renderer that has not loaded this chat yet takes its saved history.
	if (messages.length === 0) {
		return storedMessages
			.slice(0, targetIndex + 1)
			.map(decodeTrustedStoredUiMessage);
	}
	const anchor = messages.findLastIndex((message) =>
		storedIndexById.has(message.id),
	);
	const storedStart =
		anchor < 0 ? undefined : storedIndexById.get(messages[anchor]?.id ?? "");
	if (storedStart === undefined) {
		throw new Error("The chat no longer overlaps its saved history.");
	}
	return [
		...messages.slice(0, anchor),
		...storedMessages
			.slice(storedStart, targetIndex + 1)
			.map(decodeTrustedStoredUiMessage),
	];
};

// The SDK snapshots its last assistant before calling the transport. Rebase a
// segmented response before that snapshot, so prior work is not streamed twice.
export const alignLocalCapabilityContinuation = async ({
	assistantMessageId,
	chat,
	loadMessages,
}: DurableHistoryAlignment) => {
	const initialMessages = chat.messages;
	const response = initialMessages.at(-1);
	if (!response) return false;
	if (response.id === assistantMessageId) return true;
	const storedMessages = await loadMessages();
	if (chat.messages !== initialMessages) return false;
	if (!storedMessages.some((message) => message.id === response.id)) {
		throw new Error(
			"The continued response is no longer available in chat history.",
		);
	}
	const history = spliceDurableHistory({
		assistantMessageId,
		messages: initialMessages,
		storedMessages,
	});
	const canonical = createCanonicalLocalFolderToolContinuation({
		message: { ...response, id: assistantMessageId },
		storedMessage: storedMessages.find(
			(message) => message.id === assistantMessageId,
		),
		completedMessages: storedMessages,
	});
	chat.messages = [...history.slice(0, -1), canonical];
	return true;
};

// The SDK resolves a tool output against its last message, so recovery first
// makes that the saved message the run waits on. It commits only while the
// recovery is still current once the saved history has loaded.
export const seedLocalCapabilityContinuation = async ({
	assistantMessageId,
	chat,
	isCurrent,
	loadMessages,
}: DurableHistoryAlignment & { isCurrent: () => Promise<boolean> }) => {
	const initialMessages = chat.messages;
	if (initialMessages.at(-1)?.id === assistantMessageId) return true;
	const storedMessages = await loadMessages();
	if (chat.messages !== initialMessages) return false;
	// Checking validity awaits too, so newer chat state is checked once more.
	if (!(await isCurrent()) || chat.messages !== initialMessages) return false;
	chat.messages = spliceDurableHistory({
		assistantMessageId,
		messages: initialMessages,
		storedMessages,
	});
	return true;
};
