import { Chat } from "@ai-sdk/react";
import type { UIMessage, UIMessageChunk } from "ai";
import { describe, expect, it } from "vitest";
import {
	resendChatMessage,
	sendChatMessage,
	sendQueuedChatMessage,
} from "../src/lib/chat-send";
import { ChatSendUnconfirmedError } from "../src/lib/resumable-chat-transport";

const chatWith = (
	sendMessages: () => Promise<ReadableStream<UIMessageChunk>>,
) =>
	new Chat<UIMessage>({
		transport: { sendMessages, reconnectToStream: async () => null },
	});

// An accepted send whose stream then breaks.
const acceptedThenBroken = async () =>
	new ReadableStream<UIMessageChunk>({
		start(controller) {
			controller.enqueue({ type: "start" });
			controller.error(new Error("stream broke"));
		},
	});

describe("sendChatMessage", () => {
	it("reports a send unconfirmed when no acceptance receipt arrived", async () => {
		const unconfirmed = new ChatSendUnconfirmedError(
			"Something went wrong.",
			null,
		);
		const chat = chatWith(async () => {
			throw unconfirmed;
		});

		await expect(sendChatMessage(chat, { text: "Hello" })).resolves.toBe(
			"unconfirmed",
		);
		expect(chat.error).toBe(unconfirmed);
	});

	it("keeps an accepted turn sent and its stream error on the reply", async () => {
		const chat = chatWith(acceptedThenBroken);

		await expect(sendChatMessage(chat, { text: "Hello" })).resolves.toBe(
			"accepted",
		);
		expect(chat.error?.message).toBe("stream broke");
	});
});

describe("resendChatMessage", () => {
	it("re-sends the retained message under its own id after a reseed dropped it", async () => {
		const sentMessages: UIMessage[][] = [];
		const chat = new Chat<UIMessage>({
			transport: {
				sendMessages: async ({ messages }) => {
					sentMessages.push(messages);
					return new ReadableStream<UIMessageChunk>({
						start(controller) {
							controller.close();
						},
					});
				},
				reconnectToStream: async () => null,
			},
		});
		const earlier: UIMessage = {
			id: "assistant-0",
			role: "assistant",
			parts: [{ type: "text", text: "Earlier answer" }],
		};
		const failed: UIMessage = {
			id: "message-a",
			role: "user",
			parts: [{ type: "text", text: "Question A" }],
		};
		// Saved messages reseeded the chat without the unconfirmed message.
		chat.messages = [earlier];

		await resendChatMessage(chat, failed, {
			messageId: "message-a",
			text: "Question A",
		});

		expect(sentMessages[0]?.map((sent) => sent.id)).toEqual([
			"assistant-0",
			"message-a",
		]);
		expect(sentMessages[0]?.at(-1)?.parts).toEqual(failed.parts);
	});
});

describe("sendQueuedChatMessage", () => {
	it("replays a retained message absent from SDK history under its durable id", async () => {
		const sentMessages: UIMessage[][] = [];
		const chat = chatWith(async () => {
			sentMessages.push([...chat.messages]);
			return new ReadableStream<UIMessageChunk>({
				start(controller) {
					controller.close();
				},
			});
		});
		const message: UIMessage = {
			id: "retained-message",
			role: "user",
			parts: [{ type: "text", text: "BRAVO" }],
		};
		await expect(sendQueuedChatMessage(chat, message)).resolves.toBeUndefined();
		expect(sentMessages).toHaveLength(1);
		expect(sentMessages[0]).toHaveLength(1);
		expect(sentMessages[0]?.[0]).toMatchObject(message);
	});

	it("moves a retained message after later history without losing or duplicating turns", async () => {
		const sentMessages: UIMessage[][] = [];
		const chat = chatWith(async () => {
			sentMessages.push([...chat.messages]);
			return new ReadableStream<UIMessageChunk>({
				start(controller) {
					controller.close();
				},
			});
		});
		const retained: UIMessage = {
			id: "b",
			role: "user",
			parts: [{ type: "text", text: "BRAVO" }],
		};
		const earlier: UIMessage = {
			id: "a",
			role: "user",
			parts: [{ type: "text", text: "ALPHA" }],
		};
		const answer: UIMessage = {
			id: "answer-a",
			role: "assistant",
			parts: [{ type: "text", text: "ALPHA reply" }],
		};
		chat.messages = [retained, earlier, answer];

		await sendQueuedChatMessage(chat, retained);

		expect(sentMessages).toHaveLength(1);
		expect(sentMessages[0]?.map((message) => message.id)).toEqual([
			"a",
			"answer-a",
			"b",
		]);
		expect(sentMessages[0]?.slice(0, 2)).toEqual([earlier, answer]);
		expect(sentMessages[0]?.at(-1)).toMatchObject(retained);
	});

	it("hands any failure to the queued row and clears it from the reply", async () => {
		const chat = chatWith(acceptedThenBroken);

		await expect(
			sendQueuedChatMessage(chat, {
				id: "queued-message",
				role: "user",
				parts: [{ type: "text", text: "Hello" }],
			}),
		).rejects.toThrow("stream broke");
		expect(chat.error).toBeUndefined();
	});
});
