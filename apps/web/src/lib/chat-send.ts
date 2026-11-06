import type { Chat } from "@ai-sdk/react";
import type { UIMessage } from "ai";
import { ChatSendUnconfirmedError } from "@/lib/resumable-chat-transport";

// Whether the server confirmed a send. The SDK records transport failures on
// the chat and resolves sendMessage, so a send without an acceptance receipt
// is "unconfirmed" and its error stays on the chat for display and Retry.
// Once accepted, the turn is saved: a later stream failure stays on the chat
// as the reply's error and its Retry regenerates that answer.
export type ChatSendOutcome = "accepted" | "unconfirmed";

export const sendChatMessage = async (
	chat: Pick<Chat<UIMessage>, "sendMessage" | "error">,
	...args: Parameters<Chat<UIMessage>["sendMessage"]>
): Promise<ChatSendOutcome> => {
	await chat.sendMessage(...args);
	return chat.error instanceof ChatSendUnconfirmedError
		? "unconfirmed"
		: "accepted";
};

// Re-sends a message whose acceptance never arrived, under its own id, so the
// server stores it once. The chat may have been reseeded from saved messages
// without it, so it is put back as the latest message first.
export const resendChatMessage = (
	chat: Pick<Chat<UIMessage>, "messages" | "sendMessage" | "error">,
	message: UIMessage,
	...args: Parameters<Chat<UIMessage>["sendMessage"]>
) => {
	chat.messages = [
		...chat.messages.filter((current) => current.id !== message.id),
		message,
	];
	return sendChatMessage(chat, ...args);
};

// Queue failures belong to the recoverable row, not to the current assistant
// reply, so any failure is taken off the chat and reported to the row.
export const sendQueuedChatMessage = async (
	chat: Pick<
		Chat<UIMessage>,
		"messages" | "sendMessage" | "error" | "clearError"
	>,
	message: UIMessage,
	options?: Parameters<Chat<UIMessage>["sendMessage"]>[1],
) => {
	await resendChatMessage(
		chat,
		message,
		{ ...message, messageId: message.id },
		options,
	);
	const { error } = chat;
	if (!error) return;
	chat.clearError();
	throw error;
};
