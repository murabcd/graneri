import { Chat } from "@ai-sdk/react";
import type { UIMessage, UIMessageChunk } from "ai";
import { describe, expect, it, vi } from "vitest";
import {
	alignLocalCapabilityContinuation,
	seedLocalCapabilityContinuation,
} from "@/lib/local-capability-continuation";

describe("rotated desktop-local continuation", () => {
	it("does not replace newer chat state when its snapshot arrives late", async () => {
		const chat = {
			messages: [{ id: "old", role: "assistant" as const, parts: [] }],
		};
		const newer = [{ id: "new", role: "assistant" as const, parts: [] }];
		const aligned = await alignLocalCapabilityContinuation({
			assistantMessageId: "current",
			chat,
			loadMessages: async () => {
				chat.messages = newer;
				return [];
			},
		});
		expect(aligned).toBe(false);
		expect(chat.messages).toBe(newer);
	});
	it("rebases the SDK before streaming so completed segments appear only once", async () => {
		const tool: UIMessage["parts"][number] = {
			type: "tool-list_local_directory",
			toolCallId: "local",
			state: "input-available",
			input: { rootIndex: 0, relativePath: "." },
		};
		const original: UIMessage = {
			id: "old",
			role: "assistant",
			parts: [
				{ type: "step-start" },
				{ type: "text", text: "Before steer" },
				{ type: "step-start" },
				tool,
			],
		};
		const stored = [
			{
				id: "old",
				role: "assistant" as const,
				partsJson: JSON.stringify(original.parts.slice(0, 2)),
			},
			{
				id: "steer",
				role: "user" as const,
				partsJson: JSON.stringify([{ type: "text", text: "Inspect folder" }]),
			},
			{
				id: "current",
				role: "assistant" as const,
				partsJson: JSON.stringify(original.parts.slice(2)),
			},
		];
		const sent: UIMessage[][] = [];
		let resolveFinished: () => void = () => undefined;
		const finished = new Promise<void>((resolve) => {
			resolveFinished = resolve;
		});
		let shouldContinue = true;
		const chat = new Chat<UIMessage>({
			messages: [
				{
					id: "older-than-snapshot",
					role: "user",
					parts: [{ type: "text", text: "Older history" }],
				},
				original,
			],
			sendAutomaticallyWhen: async () => {
				if (!shouldContinue) return false;
				shouldContinue = false;
				await alignLocalCapabilityContinuation({
					assistantMessageId: "current",
					chat,
					loadMessages: async () => stored,
				});
				return true;
			},
			transport: {
				reconnectToStream: async () => null,
				sendMessages: async ({ messages }) => {
					sent.push(structuredClone(messages));
					return new ReadableStream<UIMessageChunk>({
						start(controller) {
							for (const chunk of [
								{ type: "start", messageId: "current" },
								{ type: "start-step" },
								{ type: "text-start", id: "text" },
								{ type: "text-delta", id: "text", delta: "After steer" },
								{ type: "text-end", id: "text" },
								{ type: "finish" },
							] satisfies UIMessageChunk[])
								controller.enqueue(chunk);
							controller.close();
						},
					});
				},
			},
			onFinish: () => resolveFinished(),
		});
		await chat.addToolOutput({
			tool: "list_local_directory",
			toolCallId: "local",
			output: {
				entries: [],
				path: ".",
				nextCursor: null,
				visitedEntries: 0,
				excludedEntries: 0,
			},
		});
		await finished;
		expect(chat.error).toBeUndefined();
		expect(sent[0]?.map((message) => message.id)).toEqual([
			"older-than-snapshot",
			"old",
			"steer",
			"current",
		]);
		expect(chat.messages.map((message) => message.id)).toEqual([
			"older-than-snapshot",
			"old",
			"steer",
			"current",
		]);
		expect(
			chat.messages
				.flatMap((message) => message.parts)
				.filter((part) => part.type === "text")
				.map((part) => part.text),
		).toEqual([
			"Older history",
			"Before steer",
			"Inspect folder",
			"After steer",
		]);
		const loadAgain = vi.fn();
		expect(
			await alignLocalCapabilityContinuation({
				assistantMessageId: "current",
				chat,
				loadMessages: loadAgain,
			}),
		).toBe(true);
		expect(loadAgain).not.toHaveBeenCalled();
	});

	it("does not reload history when the assistant identity is unchanged", async () => {
		const loadMessages = vi.fn();
		await alignLocalCapabilityContinuation({
			assistantMessageId: "current",
			chat: { messages: [{ id: "current", role: "assistant", parts: [] }] },
			loadMessages,
		});
		expect(loadMessages).not.toHaveBeenCalled();
	});

	it("seeds recovery with saved history through the pending message", async () => {
		const pendingParts = [
			{ type: "step-start" },
			{
				type: "tool-list_local_directory",
				toolCallId: "local",
				state: "input-available",
				input: { rootIndex: 0, relativePath: "." },
			},
		];
		const chat = {
			messages: [
				{
					id: "older-than-snapshot",
					role: "user" as const,
					parts: [{ type: "text" as const, text: "Older history" }],
				},
				{
					id: "prompt",
					role: "user" as const,
					parts: [{ type: "text" as const, text: "Read it" }],
				},
				{ id: "stale-copy", role: "assistant" as const, parts: [] },
			] satisfies UIMessage[],
		};
		await expect(
			seedLocalCapabilityContinuation({
				assistantMessageId: "current",
				chat,
				isCurrent: async () => true,
				loadMessages: async () => [
					{
						id: "prompt",
						role: "user",
						partsJson: JSON.stringify([{ type: "text", text: "Read it" }]),
					},
					{
						id: "current",
						role: "assistant",
						partsJson: JSON.stringify(pendingParts),
					},
					{
						id: "accepted-steer",
						role: "user",
						partsJson: JSON.stringify([{ type: "text", text: "Also cite" }]),
					},
				],
			}),
		).resolves.toBe(true);

		expect(chat.messages.map((message) => message.id)).toEqual([
			"older-than-snapshot",
			"prompt",
			"current",
		]);
		expect(chat.messages.at(-1)?.parts).toEqual(pendingParts);
	});

	it("refuses to seed recovery from history that no longer overlaps the chat", async () => {
		const chat = {
			messages: [{ id: "elsewhere", role: "user" as const, parts: [] }],
		};
		await expect(
			seedLocalCapabilityContinuation({
				assistantMessageId: "current",
				chat,
				isCurrent: async () => true,
				loadMessages: async () => [
					{ id: "current", role: "assistant", partsJson: "[]" },
				],
			}),
		).rejects.toThrow("The chat no longer overlaps its saved history.");
	});

	it("seeds a renderer that has not loaded the chat from saved history", async () => {
		const chat: { messages: UIMessage[] } = { messages: [] };
		await seedLocalCapabilityContinuation({
			assistantMessageId: "current",
			chat,
			isCurrent: async () => true,
			loadMessages: async () => [
				{ id: "prompt", role: "user", partsJson: "[]" },
				{ id: "current", role: "assistant", partsJson: "[]" },
				{ id: "accepted-steer", role: "user", partsJson: "[]" },
			],
		});
		expect(chat.messages.map((message) => message.id)).toEqual([
			"prompt",
			"current",
		]);
	});

	it("keeps the chat unchanged when recovery stops being current while history loads", async () => {
		const initial: UIMessage[] = [
			{ id: "prompt", role: "user", parts: [] },
			{ id: "stale-copy", role: "assistant", parts: [] },
		];
		const chat = { messages: initial };
		await expect(
			seedLocalCapabilityContinuation({
				assistantMessageId: "current",
				chat,
				isCurrent: async () => false,
				loadMessages: async () => [
					{ id: "prompt", role: "user", partsJson: "[]" },
					{ id: "current", role: "assistant", partsJson: "[]" },
				],
			}),
		).resolves.toBe(false);
		expect(chat.messages).toBe(initial);
	});
});
