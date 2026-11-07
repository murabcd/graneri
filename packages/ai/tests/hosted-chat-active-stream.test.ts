import type { UIMessage } from "ai";
import { describe, expect, it, vi } from "vitest";
import {
	createHostedActiveChatStreamSession,
	createHostedActiveStreamSession,
	HOSTED_ACTIVE_STREAM_FLUSH_INTERVAL_MS,
	HostedActiveChatStreamPersister,
	type HostedActiveStreamPersister,
	type HostedActiveStreamSession,
	pipeHostedActiveStreamEvents,
} from "../src/hosted-chat-active-stream.mjs";
import { HOSTED_STREAM_START_CURSOR } from "../src/hosted-chat-stream-resume.mjs";
import type { HostedTurnInputBuffer } from "../src/hosted-chat-turn-input-buffer.mjs";
import { createHostedTurnInputBuffer } from "../src/hosted-chat-turn-input-buffer.mjs";

const subscribeFromStart = (session: {
	subscribe: HostedActiveStreamSession["subscribe"];
}) => {
	const subscription = session.subscribe<{
		type: string;
		id?: string;
		delta?: string;
		value?: string;
	}>(HOSTED_STREAM_START_CURSOR);
	if (!subscription.ok) {
		throw new Error(`Subscription failed: ${subscription.reason}`);
	}
	return subscription.stream;
};

const collectStream = async <T>(stream: ReadableStream<T>) => {
	const reader = stream.getReader();
	const chunks: T[] = [];

	for (;;) {
		const { done, value } = await reader.read();
		if (done) {
			return chunks;
		}
		chunks.push(value);
	}
};

const createTestPersister = (
	overrides: Partial<HostedActiveStreamPersister> = {},
): HostedActiveStreamPersister => ({
	failure: null,
	messageId: "stream-1",
	responseMessage: { id: "stream-1", role: "assistant", parts: [] },
	runId: "run-1",
	start: vi.fn().mockResolvedValue(undefined),
	append: vi.fn(),
	replaceParts: vi.fn(),
	startToolCall: vi.fn().mockResolvedValue(undefined),
	finishToolCall: vi.fn().mockResolvedValue(undefined),
	transitionGeneration: vi.fn().mockResolvedValue(undefined),
	flush: vi.fn().mockResolvedValue(undefined),
	closePersistence: vi.fn().mockResolvedValue(undefined),
	discardPending: vi.fn(),
	...overrides,
});

const createTestActiveStreamSession = ({
	persister = createTestPersister(),
	turnInput = createHostedTurnInputBuffer(),
	...args
}: Omit<
	Parameters<typeof createHostedActiveStreamSession>[0],
	"persister" | "turnInput"
> & {
	persister?: HostedActiveStreamPersister;
	turnInput?: HostedTurnInputBuffer;
}) => createHostedActiveStreamSession({ ...args, persister, turnInput });

const createPersisterCallbacks = () => ({
	startActiveStream: vi.fn().mockResolvedValue(undefined),
	updateActiveStream: vi.fn().mockResolvedValue(undefined),
	startActiveStreamToolCall: vi.fn().mockResolvedValue(undefined),
	finishActiveStreamToolCall: vi.fn().mockResolvedValue(undefined),
	transitionActiveStreamGeneration: vi.fn().mockResolvedValue(undefined),
});

describe("hosted active chat stream", () => {
	it("batches active stream deltas and tool calls through adapter callbacks", async () => {
		const callbacks = createPersisterCallbacks();
		const {
			finishActiveStreamToolCall,
			startActiveStream,
			startActiveStreamToolCall,
			updateActiveStream,
		} = callbacks;
		const persister = new HostedActiveChatStreamPersister({
			workspaceId: "workspace-1",
			chatId: "chat-1",
			messageId: "stream-1",
			runId: "run-1",
			...callbacks,
		});

		await persister.start();
		persister.append("hello");
		persister.append(" world");
		persister.replaceParts([
			{ type: "text", text: "hello world", state: "streaming" },
		]);
		await persister.startToolCall({
			toolCallId: "tool-call-1",
			toolName: "search",
			input: { query: "graneri" },
		});
		await persister.finishToolCall({
			toolCallId: "tool-call-1",
			status: "completed",
			output: { result: "ok" },
		});
		await persister.closePersistence();

		expect(startActiveStream).toHaveBeenCalledWith({
			workspaceId: "workspace-1",
			chatId: "chat-1",
			runId: "run-1",
		});
		expect(updateActiveStream).toHaveBeenCalledTimes(1);
		expect(updateActiveStream).toHaveBeenCalledWith({
			workspaceId: "workspace-1",
			chatId: "chat-1",
			runId: "run-1",
			assistantMessageId: "stream-1",
			delta: "hello world",
			partsJson: JSON.stringify([
				{ type: "text", text: "hello world", state: "streaming" },
			]),
		});
		expect(startActiveStreamToolCall).toHaveBeenCalledWith({
			workspaceId: "workspace-1",
			chatId: "chat-1",
			runId: "run-1",
			assistantMessageId: "stream-1",
			toolCallId: "tool-call-1",
			toolName: "search",
			inputJson: JSON.stringify({ query: "graneri" }),
		});
		expect(finishActiveStreamToolCall).toHaveBeenCalledWith({
			workspaceId: "workspace-1",
			chatId: "chat-1",
			runId: "run-1",
			assistantMessageId: "stream-1",
			toolCallId: "tool-call-1",
			status: "completed",
			outputJson: JSON.stringify({ result: "ok" }),
			errorText: undefined,
		});
	});

	it("sends text-only part growth as an append and structural changes in full", async () => {
		const callbacks = createPersisterCallbacks();
		const { updateActiveStream } = callbacks;
		const persister = new HostedActiveChatStreamPersister({
			workspaceId: "workspace-1",
			chatId: "chat-1",
			messageId: "stream-1",
			runId: "run-1",
			...callbacks,
		});
		const flushWith = async (delta: string, parts: UIMessage["parts"]) => {
			if (delta) persister.append(delta);
			persister.replaceParts(parts);
			await persister.flush();
			return updateActiveStream.mock.calls.at(-1)?.[0];
		};
		const tool = {
			type: "tool-search",
			toolCallId: "tool-1",
			state: "input-available",
			input: { query: "graneri" },
		} as const;

		expect(
			await flushWith("He", [{ type: "text", text: "He", state: "streaming" }]),
		).toMatchObject({ delta: "He", partsJson: expect.any(String) });
		const append = await flushWith("llo", [
			{ type: "text", text: "Hello", state: "streaming" },
		]);
		expect(append).toMatchObject({
			delta: "llo",
			partsTextAppend: { index: 0, delta: "llo" },
		});
		expect(append).not.toHaveProperty("partsJson");

		const callsBeforeNoop = updateActiveStream.mock.calls.length;
		await flushWith("", [{ type: "text", text: "Hello", state: "streaming" }]);
		expect(updateActiveStream).toHaveBeenCalledTimes(callsBeforeNoop);

		const structural: UIMessage["parts"] = [
			{ type: "text", text: "Hello", state: "done" },
			tool,
		];
		expect(await flushWith("", structural)).toMatchObject({
			partsJson: JSON.stringify(structural),
		});

		// A new generation starts from a different server snapshot.
		await persister.transitionGeneration({
			nextAssistantMessageId: "stream-2",
			activeAssistantMessage: {
				id: "stream-2",
				role: "assistant",
				parts: [{ type: "text", text: "Next", state: "streaming" }],
			},
		});
		expect(
			await flushWith("!", [
				{ type: "text", text: "Next!", state: "streaming" },
			]),
		).toMatchObject({
			assistantMessageId: "stream-2",
			partsJson: JSON.stringify([
				{ type: "text", text: "Next!", state: "streaming" },
			]),
		});
	});

	it("surfaces scheduled active stream append failures through close", async () => {
		vi.useFakeTimers();
		try {
			const startActiveStream = vi.fn().mockResolvedValue(undefined);
			const updateActiveStream = vi
				.fn()
				.mockRejectedValue(new Error("append failed"));
			const persister = new HostedActiveChatStreamPersister({
				workspaceId: "workspace-1",
				chatId: "chat-1",
				messageId: "stream-1",
				runId: "run-1",
				...createPersisterCallbacks(),
				startActiveStream,
				updateActiveStream,
			});

			persister.append("hello");
			vi.advanceTimersByTime(HOSTED_ACTIVE_STREAM_FLUSH_INTERVAL_MS);
			await Promise.resolve();
			await Promise.resolve();

			await expect(persister.closePersistence()).rejects.toThrow(
				"append failed",
			);
		} finally {
			vi.useRealTimers();
		}
	});

	it("drops pending active stream text after cleanup closes persistence", async () => {
		vi.useFakeTimers();
		try {
			const startActiveStream = vi.fn().mockResolvedValue(undefined);
			const updateActiveStream = vi.fn().mockResolvedValue(undefined);
			const persister = new HostedActiveChatStreamPersister({
				workspaceId: "workspace-1",
				chatId: "chat-1",
				messageId: "stream-1",
				runId: "run-1",
				...createPersisterCallbacks(),
				startActiveStream,
				updateActiveStream,
			});

			persister.append("hello");
			persister.discardPending();
			vi.advanceTimersByTime(HOSTED_ACTIVE_STREAM_FLUSH_INTERVAL_MS);
			await persister.closePersistence();

			expect(updateActiveStream).not.toHaveBeenCalled();
		} finally {
			vi.useRealTimers();
		}
	});

	it("drops buffered active stream text captured behind an in-flight flush after discard", async () => {
		let resolveFirstFlush: (() => void) | null = null;
		const firstFlush = new Promise<void>((resolve) => {
			resolveFirstFlush = resolve;
		});
		const startActiveStream = vi.fn().mockResolvedValue(undefined);
		const updateActiveStream = vi
			.fn()
			.mockReturnValueOnce(firstFlush)
			.mockResolvedValue(undefined);
		const persister = new HostedActiveChatStreamPersister({
			workspaceId: "workspace-1",
			chatId: "chat-1",
			messageId: "stream-1",
			runId: "run-1",
			...createPersisterCallbacks(),
			startActiveStream,
			updateActiveStream,
		});

		persister.append("first");
		const firstFlushPromise = persister.flush();
		await Promise.resolve();
		persister.append("second");
		const secondFlushPromise = persister.flush();
		await Promise.resolve();

		persister.discardPending();
		resolveFirstFlush?.();
		await Promise.all([firstFlushPromise, secondFlushPromise]);
		await persister.closePersistence();

		expect(updateActiveStream).toHaveBeenCalledTimes(1);
		expect(updateActiveStream).toHaveBeenCalledWith({
			workspaceId: "workspace-1",
			chatId: "chat-1",
			runId: "run-1",
			assistantMessageId: "stream-1",
			delta: "first",
		});
	});

	it("closes active stream persistence by flushing accepted text and rejecting later appends", async () => {
		vi.useFakeTimers();
		try {
			const startActiveStream = vi.fn().mockResolvedValue(undefined);
			const updateActiveStream = vi.fn().mockResolvedValue(undefined);
			const persister = new HostedActiveChatStreamPersister({
				workspaceId: "workspace-1",
				chatId: "chat-1",
				messageId: "stream-1",
				runId: "run-1",
				...createPersisterCallbacks(),
				startActiveStream,
				updateActiveStream,
			});

			persister.append("accepted");
			await persister.closePersistence();
			persister.append(" ignored");
			vi.advanceTimersByTime(HOSTED_ACTIVE_STREAM_FLUSH_INTERVAL_MS);
			await persister.flush();

			expect(updateActiveStream).toHaveBeenCalledOnce();
			expect(updateActiveStream).toHaveBeenCalledWith({
				workspaceId: "workspace-1",
				chatId: "chat-1",
				runId: "run-1",
				assistantMessageId: "stream-1",
				delta: "accepted",
			});
		} finally {
			vi.useRealTimers();
		}
	});

	it("owns active stream controller replacement and cleanup", async () => {
		const controllers = new Map();
		const existingPersister = createTestPersister();
		const persister = createTestPersister();
		const streamKey = "workspace-1:chat-1";
		const existingSession = createTestActiveStreamSession({
			controllers,
			streamKey,
			persister: existingPersister,
		});
		await existingSession.start();
		const session = createTestActiveStreamSession({
			controllers,
			streamKey,
			persister,
		});

		await session.start();
		expect(controllers.get(streamKey)).toBe(session);
		session.persister.append("hello");
		session.cleanup();

		expect(persister.start).toHaveBeenCalledOnce();
		expect(persister.append).toHaveBeenCalledWith("hello");
		expect(persister.discardPending).toHaveBeenCalledOnce();

		expect(existingSession.abortSignal.aborted).toBe(true);
		expect(existingPersister.discardPending).toHaveBeenCalledOnce();
		expect(controllers.has(streamKey)).toBe(false);
	});

	it("clears active-turn pending input during cleanup", () => {
		const session = createTestActiveStreamSession({
			controllers: new Map(),
			streamKey: "workspace-1:chat-1",
		});

		session.turnInput.extendSteerInput({ id: "queued-1", role: "user" });
		session.cleanup();

		expect(session.turnInput.takeForReplacement()).toEqual([]);
	});

	it("rejects steer attachment after the terminal generation boundary closes", () => {
		const session = createTestActiveStreamSession({
			controllers: new Map(),
			streamKey: "workspace-1:chat-1",
		});
		const steerMessage = {
			id: "queued-1",
			role: "user" as const,
			parts: [{ type: "text" as const, text: "Steer" }],
		};

		expect(session.acceptSteeredUserMessage(steerMessage)).toBe(true);
		expect(session.takePendingSteeredUserMessages(1)).toEqual([steerMessage]);
		session.beginDurableStop();
		expect(session.prepareDurableStopBoundary()).toEqual({
			consumed: [{ input: [steerMessage], stepNumber: 1 }],
			pending: [],
			preparedAt: expect.any(Number),
			steerAcceptances: [],
		});
		expect(session.acceptSteeredUserMessage(steerMessage)).toBe(false);
		expect(session.takePendingSteeredUserMessages(2)).toEqual([]);
		session.commitDurableStop();
	});

	it("retains one immutable durable stop boundary until it commits", async () => {
		const controllers = new Map();
		const streamKey = "workspace-1:chat-1";
		const session = createTestActiveStreamSession({
			controllers,
			streamKey,
		});
		await session.start();
		const steerMessage = {
			id: "steer-1",
			role: "user" as const,
			parts: [{ type: "text" as const, text: "Steer" }],
		};
		session.acceptSteeredUserMessage(steerMessage, {
			queuedMessageId: "queued-1",
			claimVersion: 2,
			messageId: steerMessage.id,
		});
		session.takePendingSteeredUserMessages(1);
		session.beginDurableStop();

		const prepared = session.prepareDurableStopBoundary();
		session.cleanup();

		expect(session.prepareDurableStopBoundary()).toBe(prepared);
		expect(Object.isFrozen(prepared)).toBe(true);
		expect(prepared).toEqual({
			consumed: [{ input: [steerMessage], stepNumber: 1 }],
			pending: [],
			preparedAt: expect.any(Number),
			steerAcceptances: [
				{
					queuedMessageId: "queued-1",
					claimVersion: 2,
					messageId: steerMessage.id,
				},
			],
		});
		expect(controllers.get(streamKey)).toBe(session);

		session.commitDurableStop();
		expect(controllers.has(streamKey)).toBe(false);
	});

	it("keeps steering closed for a durable stop when a generation restarts", async () => {
		const session = createTestActiveStreamSession({
			controllers: new Map(),
			streamKey: "workspace-1:chat-1",
		});
		const reservation = session.reserveSteeredUserMessageAcceptance();
		session.beginDurableStop();
		// A steered generation restarting while the stop awaits reservations.
		session.openSteeredUserMessageAcceptance();
		expect(session.reserveSteeredUserMessageAcceptance()).toBeNull();
		expect(
			session.acceptSteeredUserMessage({
				id: "late-steer",
				role: "user",
				parts: [{ type: "text", text: "Late" }],
			}),
		).toBe(false);

		session.prepareDurableStopBoundary();
		// Once the boundary is sealed, a reservation can no longer land in it.
		expect(
			reservation?.accept({
				id: "sealed-steer",
				role: "user",
				parts: [{ type: "text", text: "Sealed" }],
			}),
		).toBe(false);
	});

	it("disposes a session whose durable stop failed when a newer run replaces it", async () => {
		const controllers = new Map<string, HostedActiveStreamSession>();
		const streamKey = "workspace-1:chat-1";
		const stopped = createTestActiveStreamSession({ controllers, streamKey });
		const sealing = createTestActiveStreamSession({ controllers, streamKey });
		await stopped.start();
		stopped.beginDurableStop();
		stopped.failDurableStop();
		// A failed stop stays retained for a repeated stop.
		stopped.cleanup();
		expect(controllers.get(streamKey)).toBe(stopped);

		await sealing.start();
		expect(controllers.get(streamKey)).toBe(sealing);
		expect(stopped.abortSignal.aborted).toBe(true);
		expect(stopped.isBroadcastClosed()).toBe(true);

		// A stop still sealing is left to commit and dispose its own session.
		sealing.beginDurableStop();
		const replacement = createTestActiveStreamSession({
			controllers,
			streamKey,
		});
		await replacement.start();
		expect(sealing.isBroadcastClosed()).toBe(false);
		expect(() => sealing.prepareDurableStopBoundary()).not.toThrow();
	});

	it("stops buffering output once an active stream write fails", async () => {
		vi.useFakeTimers();
		try {
			const updateActiveStream = vi
				.fn()
				.mockRejectedValueOnce(new Error("append failed"))
				.mockResolvedValue(undefined);
			const persister = new HostedActiveChatStreamPersister({
				workspaceId: "workspace-1",
				chatId: "chat-1",
				messageId: "stream-1",
				runId: "run-1",
				...createPersisterCallbacks(),
				updateActiveStream,
			});

			persister.append("hello");
			await vi.advanceTimersByTimeAsync(HOSTED_ACTIVE_STREAM_FLUSH_INTERVAL_MS);
			persister.append(" world");
			persister.replaceParts([{ type: "text", text: "hello world" }]);
			await vi.advanceTimersByTimeAsync(
				HOSTED_ACTIVE_STREAM_FLUSH_INTERVAL_MS * 4,
			);

			await expect(persister.flush()).rejects.toThrow("append failed");
			// Nothing after the lost write is sent out of order.
			expect(updateActiveStream).toHaveBeenCalledTimes(1);
			expect(persister.responseMessage.parts).toEqual([
				{ type: "text", text: "hello world" },
			]);
		} finally {
			vi.useRealTimers();
		}
	});

	it("lets an issued steer reservation attach after the generation gate seals", async () => {
		const session = createTestActiveStreamSession({
			controllers: new Map(),
			streamKey: "workspace-1:chat-1",
		});
		const steerMessage = {
			id: "queued-1",
			role: "user" as const,
			parts: [{ type: "text" as const, text: "Steer" }],
		};
		const reservation = session.reserveSteeredUserMessageAcceptance();
		expect(reservation).not.toBeNull();

		session.closeSteeredUserMessageAcceptance();
		expect(session.reserveSteeredUserMessageAcceptance()).toBeNull();
		expect(
			reservation?.accept(steerMessage, {
				queuedMessageId: "queue-row-1",
				claimVersion: 2,
				messageId: steerMessage.id,
			}),
		).toBe(true);
		reservation?.release();
		await session.waitForSteeredUserMessageReservations();

		expect(session.takeSteeredUserMessageGenerationBoundary()).toEqual({
			consumed: [],
			pending: [steerMessage],
			steerAcceptances: [
				{
					queuedMessageId: "queue-row-1",
					claimVersion: 2,
					messageId: steerMessage.id,
				},
			],
		});
	});

	it("carries pending steer input to a replacement active stream session", async () => {
		const controllers = new Map();
		const streamKey = "workspace-1:chat-1";
		const oldPersister = createTestPersister();
		const oldSession = createTestActiveStreamSession({
			controllers,
			streamKey,
			persister: oldPersister,
		});
		await oldSession.start();
		const firstSteerMessage = {
			id: "queued-1",
			role: "user" as const,
			parts: [{ type: "text" as const, text: "First steer" }],
		};
		const secondSteerMessage = {
			id: "queued-2",
			role: "user" as const,
			parts: [{ type: "text" as const, text: "Second steer" }],
		};
		oldSession.acceptSteeredUserMessage(firstSteerMessage, {
			queuedMessageId: "queue-row-1",
			claimVersion: 4,
			messageId: firstSteerMessage.id,
		});
		oldSession.acceptSteeredUserMessage(secondSteerMessage);

		const newSession = createTestActiveStreamSession({
			controllers,
			streamKey,
		});
		const transferredActivities: string[] = [];
		newSession.turnInput.subscribeActivity((activity) => {
			transferredActivities.push(activity);
		});

		await newSession.start();

		expect(oldSession.abortSignal.aborted).toBe(true);
		expect(oldPersister.discardPending).toHaveBeenCalled();
		expect(oldSession.turnInput.takeForReplacement()).toEqual([]);
		expect(newSession.takePendingSteeredUserMessages(2)).toEqual([
			firstSteerMessage,
			secondSteerMessage,
		]);
		expect(newSession.takeSteeredUserMessageGenerationBoundary()).toEqual({
			consumed: [
				{
					input: [firstSteerMessage, secondSteerMessage],
					stepNumber: 2,
				},
			],
			pending: [],
			steerAcceptances: [
				{
					queuedMessageId: "queue-row-1",
					claimVersion: 4,
					messageId: firstSteerMessage.id,
				},
			],
		});
		expect(transferredActivities).toEqual(["steer", "steer"]);
	});

	it("replaces closed stream controllers without aborting finalization", async () => {
		const controllers = new Map();
		const streamKey = "workspace-1:chat-1";
		const oldPersister = createTestPersister();
		const oldSession = createTestActiveStreamSession({
			controllers,
			streamKey,
			persister: oldPersister,
		});
		await oldSession.start();
		await collectStream(
			oldSession.startBroadcast(
				new ReadableStream({
					start(controller) {
						controller.close();
					},
				}),
			),
		);
		expect(oldSession.isBroadcastClosed()).toBe(true);

		const newPersister = createTestPersister();
		const newSession = createTestActiveStreamSession({
			controllers,
			streamKey,
			persister: newPersister,
		});

		await newSession.start();

		expect(oldSession.abortSignal.aborted).toBe(false);
		expect(oldPersister.discardPending).not.toHaveBeenCalled();
		expect(controllers.get(streamKey)).toBe(newSession);
	});

	it("broadcasts active stream chunks to original and reconnect subscribers", async () => {
		const controllers = new Map();
		const streamKey = "workspace-1:chat-1";
		const session = createTestActiveStreamSession({
			controllers,
			streamKey,
		});
		const source = new ReadableStream<{ type: string; value: string }>({
			start(controller) {
				queueMicrotask(() => {
					controller.enqueue({ type: "text-delta", value: "one" });
					controller.enqueue({ type: "text-delta", value: "two" });
					controller.close();
				});
			},
		});

		await session.start();
		const originalStream = session.startBroadcast(source);
		const reconnectStream = subscribeFromStart(session);
		const [originalChunks, reconnectChunks] = await Promise.all([
			collectStream(originalStream),
			collectStream(reconnectStream),
		]);

		expect(originalChunks.map((chunk) => chunk.value)).toEqual(["one", "two"]);
		expect(reconnectChunks.map((chunk) => chunk.value)).toEqual(["one", "two"]);
		expect(controllers.get(streamKey)).toBe(session);

		session.cleanup();
		expect(controllers.has(streamKey)).toBe(false);
	});

	it("replays prior stream chunks to late reconnect subscribers", async () => {
		const controllers = new Map();
		const streamKey = "workspace-1:chat-1";
		const session = createTestActiveStreamSession({
			controllers,
			streamKey,
		});
		let sourceController:
			| ReadableStreamDefaultController<{
					type: string;
					id: string;
					delta?: string;
			  }>
			| undefined;
		const source = new ReadableStream<{
			type: string;
			id: string;
			delta?: string;
		}>({
			start(controller) {
				sourceController = controller;
			},
		});

		await session.start();
		const originalStream = session.startBroadcast(source);
		sourceController?.enqueue({ type: "text-start", id: "text-1" });
		sourceController?.enqueue({
			type: "text-delta",
			id: "text-1",
			delta: "hello",
		});
		await Promise.resolve();

		const reconnectStream = subscribeFromStart(session);
		sourceController?.enqueue({
			type: "text-delta",
			id: "text-1",
			delta: " world",
		});
		sourceController?.close();

		const [originalChunks, reconnectChunks] = await Promise.all([
			collectStream(originalStream),
			collectStream(reconnectStream),
		]);

		expect(originalChunks).toEqual([
			{ type: "text-start", id: "text-1" },
			{ type: "text-delta", id: "text-1", delta: "hello" },
			{ type: "text-delta", id: "text-1", delta: " world" },
		]);
		expect(reconnectChunks).toEqual(originalChunks);
		expect(controllers.get(streamKey)).toBe(session);

		session.cleanup();
		expect(controllers.has(streamKey)).toBe(false);
	});

	it("coalesces completed delta history for reconnect replay", async () => {
		const controllers = new Map();
		const streamKey = "workspace-1:chat-1";
		const session = createTestActiveStreamSession({
			controllers,
			streamKey,
		});
		const source = new ReadableStream({
			start(controller) {
				controller.enqueue({ type: "text-start", id: "text-1" });
				controller.enqueue({
					type: "text-delta",
					id: "text-1",
					delta: "hello",
				});
				controller.enqueue({
					type: "text-delta",
					id: "text-1",
					delta: " world",
				});
				controller.close();
			},
		});

		await session.start();
		await collectStream(session.startBroadcast(source));
		const replayedChunks = await collectStream(subscribeFromStart(session));

		expect(replayedChunks).toEqual([
			{ type: "text-start", id: "text-1" },
			{ type: "text-delta", id: "text-1", delta: "hello world" },
		]);
		session.cleanup();
	});

	it("creates chat-scoped active stream sessions through adapter callbacks", async () => {
		const controllers = new Map();
		const callbacks = createPersisterCallbacks();
		const { startActiveStream, updateActiveStream } = callbacks;
		const session = createHostedActiveChatStreamSession({
			controllers,
			workspaceId: "workspace-1",
			chatId: "chat-1",
			messageId: "stream-1",
			runId: "run-1",
			callbacks,
		});

		await session.start();
		expect(controllers.get("workspace-1:chat-1")).toBe(session);
		session.persister.append("hello");
		await session.persister.closePersistence();
		session.cleanup();

		expect(controllers.has("workspace-1:chat-1")).toBe(false);
		expect(startActiveStream).toHaveBeenCalledWith({
			workspaceId: "workspace-1",
			chatId: "chat-1",
			runId: "run-1",
		});
		expect(updateActiveStream).toHaveBeenCalledWith({
			workspaceId: "workspace-1",
			chatId: "chat-1",
			runId: "run-1",
			assistantMessageId: "stream-1",
			delta: "hello",
		});
	});

	it("pipes stream chunks while updating text snapshots and tool lifecycle state", async () => {
		const persister = createTestPersister();
		const inputChunks = [
			{ type: "text-delta", delta: "hello" },
			{
				type: "tool-input-available",
				toolCallId: "tool-call-1",
				toolName: "search",
				input: { query: "graneri" },
			},
			{
				type: "tool-output-error",
				toolCallId: "tool-call-1",
				errorText: "search failed",
			},
			{ type: "text-delta", delta: " world" },
		];
		const stream = new ReadableStream<(typeof inputChunks)[number]>({
			start(controller) {
				for (const chunk of inputChunks) {
					controller.enqueue(chunk);
				}
				controller.close();
			},
		});
		const onFlush = vi.fn().mockResolvedValue(undefined);

		const outputChunks = await collectStream(
			pipeHostedActiveStreamEvents({
				onError: vi.fn().mockResolvedValue(undefined),
				onFlush,
				stream,
				persister,
			}),
		);

		expect(outputChunks).toEqual(inputChunks);
		expect(persister.append).toHaveBeenCalledTimes(2);
		expect(persister.append).toHaveBeenNthCalledWith(1, "hello");
		expect(persister.append).toHaveBeenNthCalledWith(2, " world");
		expect(persister.startToolCall).toHaveBeenCalledWith({
			toolCallId: "tool-call-1",
			toolName: "search",
			input: { query: "graneri" },
		});
		expect(persister.finishToolCall).toHaveBeenCalledWith({
			toolCallId: "tool-call-1",
			status: "failed",
			errorText: "search failed",
		});
		expect(onFlush).toHaveBeenCalledOnce();
	});

	it("reports terminalization failures before propagating stream errors", async () => {
		const failure = new Error("terminalization failed");
		const onError = vi.fn().mockResolvedValue(undefined);
		const stream = new ReadableStream<{ type: string; delta: string }>({
			start(controller) {
				controller.enqueue({ type: "text-delta", delta: "hello" });
				controller.close();
			},
		});

		const pipedStream = pipeHostedActiveStreamEvents({
			onError,
			onFlush: vi.fn().mockRejectedValue(failure),
			stream,
			persister: createTestPersister(),
		});

		await expect(collectStream(pipedStream)).rejects.toThrow(
			"terminalization failed",
		);
		expect(onError).toHaveBeenCalledOnce();
		expect(onError).toHaveBeenCalledWith(failure);
	});

	it("reports tool persistence failures before propagating stream errors", async () => {
		const failure = new Error("tool call persist failed");
		const onError = vi.fn().mockResolvedValue(undefined);
		const stream = new ReadableStream<{
			type: string;
			toolCallId: string;
			toolName: string;
			input: { query: string };
		}>({
			start(controller) {
				controller.enqueue({
					type: "tool-input-available",
					toolCallId: "tool-call-1",
					toolName: "search",
					input: { query: "graneri" },
				});
				controller.close();
			},
		});

		const pipedStream = pipeHostedActiveStreamEvents({
			onError,
			onFlush: vi.fn().mockResolvedValue(undefined),
			stream,
			persister: createTestPersister({
				startToolCall: vi.fn().mockRejectedValue(failure),
			}),
		});

		await expect(collectStream(pipedStream)).rejects.toThrow(
			"tool call persist failed",
		);
		expect(onError).toHaveBeenCalledOnce();
		expect(onError).toHaveBeenCalledWith(failure);
	});
});
