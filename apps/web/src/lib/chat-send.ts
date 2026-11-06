import type { Chat } from "@ai-sdk/react";
import type { UIMessage } from "ai";
import { ChatSendUnconfirmedError } from "@/lib/resumable-chat-transport";

// A submission fails only when no acceptance receipt arrived. The SDK records
// transport failures on the chat and resolves sendMessage; once accepted, the
// turn is saved, so a later stream failure stays on the chat as the reply's
// error and its Retry regenerates that answer.
export const sendChatMessage = async (
	chat: Pick<Chat<UIMessage>, "sendMessage" | "error">,
	...args: Parameters<Chat<UIMessage>["sendMessage"]>
) => {
	await chat.sendMessage(...args);
	if (chat.error instanceof ChatSendUnconfirmedError) throw chat.error;
};

// Re-sends a message whose acceptance never arrived, under its own id, so the
// server stores it once. The chat may have been reseeded from saved messages
// without it, so it is put back as the latest message first.
export const resendChatMessage = async (
	chat: Pick<Chat<UIMessage>, "messages" | "sendMessage" | "error">,
	message: UIMessage,
	...args: Parameters<Chat<UIMessage>["sendMessage"]>
) => {
	chat.messages = [
		...chat.messages.filter((current) => current.id !== message.id),
		message,
	];
	await sendChatMessage(chat, ...args);
};

// Queue failures belong to the recoverable row, not to the current assistant
// reply, so any failure is taken off the chat and reported to the row.
export const sendQueuedChatMessage = async (
	chat: Pick<Chat<UIMessage>, "sendMessage" | "error" | "clearError">,
	...args: Parameters<Chat<UIMessage>["sendMessage"]>
) => {
	await chat.sendMessage(...args);
	const { error } = chat;
	if (!error) return;
	chat.clearError();
	throw error;
};
