import { DEFAULT_CHAT_SETTINGS } from "@workspace/ai/chat-settings";
import {
	AbstractChat,
	type ChatState,
	type ChatTransport,
	type UIMessage,
} from "ai";
import { describe, expect, it, vi } from "vitest";
import type { Id } from "../../../convex/_generated/dataModel";
import { appendLocalOptimisticChatMessages } from "../src/lib/chat-message-state";
import { sendQueuedChatMessage } from "../src/lib/chat-send";
import { createQueuedChatSession } from "../src/lib/queued-chat-session";
import {
	getQueuedChatSession,
	retainQueuedChatSession,
} from "../src/lib/queued-chat-sessions";

const queuedMessage = {
	_id: "queued-1" as Id<"assistantQueuedMessages">,
	_creationTime: 1,
	chatId: "chat-1",
	createdAt: 1,
	messageId: "queued-message-1",
	ownerTokenIdentifier: "owner",
	filesJson: "[]",
	requestBodyJson: JSON.stringify({
		...DEFAULT_CHAT_SETTINGS,
		localCapabilitySession: null,
		projectId: null,
		timezone: "UTC",
	}),
	runId: "run-1" as Id<"assistantRuns">,
	status: "queued" as const,
	text: "Follow up",
	updatedAt: 1,
	workspaceId: "workspace-1" as Id<"workspaces">,
};
const replay = { type: "replay", origin: "manual", queuedMessage } as const;
const receipt = { queuedMessageId: queuedMessage._id, type: "replay" } as const;
const environment = () => ({
	resolveConvexToken: vi
		.fn<() => Promise<string | null>>()
		.mockResolvedValue("token"),
	removeSentMessage: vi.fn<(messageId: string) => void>(),
	sendMessage: vi.fn().mockResolvedValue(undefined),
});

const deferred = <T>() => {
	let resolve!: (value: T) => void;
	let reject!: (error: Error) => void;
	const promise = new Promise<T>((yes, no) => {
		resolve = yes;
		reject = no;
	});
	return { promise, resolve, reject };
};

const createFailingAiSdkChat = () => {
	const state: ChatState<UIMessage> = {
		error: undefined,
		messages: [],
		popMessage: () => {
			state.messages.pop();
		},
		pushMessage: (message) => {
			state.messages.push(message);
		},
		replaceMessage: (index, message) => {
			state.messages[index] = message;
		},
		snapshot: (value) => value,
		status: "ready",
	};
	const transport: ChatTransport<UIMessage> = {
		reconnectToStream: async () => null,
		sendMessages: async () => {
			throw new TypeError("fetch failed");
		},
	};

	return new (class extends AbstractChat<UIMessage> {})({ state, transport });
};

describe("queued chat session", () => {
	it.each([
		"before",
		"after",
	])("releases replay when the successor appears %s acceptance", async (order) => {
		const session = createQueuedChatSession("workspace-1:chat-1");
		session.observeRun("run-1");
		session.observeRun(null);
		const env = environment();
		env.sendMessage.mockImplementation(async () => {
			if (order === "before") {
				session.observeRun("run-2");
				session.observeRun(null);
			}
			session.accept(receipt);
		});
		await session.send(replay, env);
		expect(session.getSnapshot().isReplayPending).toBe(order === "after");
		session.observeRun("run-2");
		session.observeRun(null);
		expect(session.getSnapshot().isReplayPending).toBe(false);
	});

	it("records replay predecessor after token preparation", async () => {
		const session = createQueuedChatSession("workspace-1:chat-1");
		const token = deferred<string>();
		const env = environment();
		env.resolveConvexToken.mockReturnValue(token.promise);
		env.sendMessage.mockImplementation(async () => session.accept(receipt));
		const sending = session.send(replay, env);
		session.observeRun("run-2");
		token.resolve("token");
		await sending;
		expect(session.getSnapshot().isReplayPending).toBe(true);
		session.observeRun("run-3");
		expect(session.getSnapshot().isReplayPending).toBe(false);
	});

	it("shares one send reservation between manual replay and steer", async () => {
		const session = createQueuedChatSession("workspace-1:chat-1");
		const token = deferred<string>();
		const env = environment();
		env.resolveConvexToken.mockReturnValue(token.promise);
		const sending = session.send(replay, env);
		await expect(
			session.send(
				{
					type: "steer",
					origin: "manual",
					queuedMessage,
					runId: queuedMessage.runId,
				},
				environment(),
			),
		).resolves.toEqual({ status: "busy" });
		token.resolve("token");
		await sending;
		expect(env.sendMessage).toHaveBeenCalledOnce();
	});

	it("keeps a late steer visible through replay and reconciles it by durable identity", async () => {
		const session = createQueuedChatSession("workspace-1:chat-1");
		const env = environment();
		await expect(
			session.send(
				{
					type: "steer",
					origin: "manual",
					queuedMessage,
					runId: queuedMessage.runId,
				},
				env,
			),
		).resolves.toEqual({ status: "requeued" });
		const pending = [...session.getSnapshot().pendingMessages.values()];
		expect(pending).toHaveLength(1);
		expect(pending[0].id).toBe(queuedMessage.messageId);
		// The visible SDK has already reseeded from saved history, while the
		// independent dispatcher is still preparing the replay.
		const savedReply: UIMessage = {
			id: "assistant-1",
			role: "assistant",
			parts: [{ type: "text", text: "Reply" }],
		};
		expect(
			appendLocalOptimisticChatMessages({
				displayMessages: [savedReply],
				localOptimisticMessages: pending,
			}).map((message) => message.id),
		).toEqual(["assistant-1", queuedMessage.messageId]);
		session.accept({ queuedMessageId: queuedMessage._id, type: "steer" });
		session.reconcileAccepted([]);
		expect(session.getSnapshot().pendingMessages.size).toBe(1);
		session.reconcilePersistedMessages(pending);
		expect(session.getSnapshot().pendingMessages.size).toBe(0);
	});

	it("retains acceptance after reactive rows disappear and the response body fails", async () => {
		const session = createQueuedChatSession("workspace-1:chat-1");
		const env = environment();
		env.sendMessage.mockImplementation(async () => {
			session.accept({ ...receipt, type: "steer" });
			session.reconcileAccepted([]);
			throw new Error("body failed");
		});
		await expect(
			session.send(
				{
					type: "steer",
					origin: "manual",
					queuedMessage,
					runId: queuedMessage.runId,
				},
				env,
			),
		).resolves.toMatchObject({ status: "failed", accepted: true });
		expect(session.getSnapshot().pendingMessages.size).toBe(1);
	});

	it("does not release a newer send when an accepted response fails", async () => {
		const session = createQueuedChatSession("workspace-1:chat-1");
		const first = deferred<void>();
		const second = deferred<void>();
		const env = environment();
		env.sendMessage.mockImplementationOnce(async () => {
			session.accept({ ...receipt, type: "steer" });
			await first.promise;
		});
		const sendingFirst = session.send(
			{
				type: "steer",
				origin: "manual",
				queuedMessage,
				runId: queuedMessage.runId,
			},
			env,
		);
		await vi.waitFor(() => expect(env.sendMessage).toHaveBeenCalledOnce());
		const next = {
			...queuedMessage,
			_id: "queued-2" as Id<"assistantQueuedMessages">,
		};
		const nextEnv = environment();
		nextEnv.sendMessage.mockReturnValue(second.promise);
		const sendingSecond = session.send(
			{
				type: "steer",
				origin: "manual",
				queuedMessage: next,
				runId: next.runId,
			},
			nextEnv,
		);
		first.reject(new Error("disconnected"));
		await sendingFirst;
		expect(session.getSnapshot().sending?.id).toBe(next._id);
		second.resolve();
		await sendingSecond;
		expect(session.getSnapshot().sending).toBeNull();
	});

	it("rolls back only an unaccepted steer", async () => {
		const session = createQueuedChatSession("workspace-1:chat-1");
		const env = environment();
		env.sendMessage.mockRejectedValue(new Error("failed"));
		await expect(
			session.send(
				{
					type: "steer",
					origin: "manual",
					queuedMessage,
					runId: queuedMessage.runId,
				},
				env,
			),
		).resolves.toMatchObject({ status: "failed", accepted: false });
		expect(session.getSnapshot().pendingMessages.size).toBe(0);
	});

	it("does not send or accept a request after its scope disconnects", async () => {
		const session = createQueuedChatSession("workspace-1:chat-1");
		const disconnect = session.connect();
		const env = environment();
		const token = deferred<string>();
		env.resolveConvexToken.mockReturnValue(token.promise);
		const sending = session.send(replay, env);
		disconnect();
		token.resolve("token");
		await expect(sending).resolves.toEqual({ status: "canceled" });
		session.accept(receipt);
		expect(env.sendMessage).not.toHaveBeenCalled();
		expect(session.getSnapshot().acceptedIds.size).toBe(0);
	});

	it("does not block the queue on a replay acceptance without a send", () => {
		const session = createQueuedChatSession("workspace-1:chat-1");
		session.accept(receipt);
		expect(session.getSnapshot().isReplayPending).toBe(false);
		expect(session.getSnapshot().acceptedIds.has(queuedMessage._id)).toBe(true);
	});

	it("releases replay when its successor ran entirely between run updates", async () => {
		const session = createQueuedChatSession("workspace-1:chat-1");
		session.observeRun("run-1");
		session.observeRun(null);
		const env = environment();
		env.sendMessage.mockImplementation(async () => session.accept(receipt));
		await session.send(replay, env);
		expect(session.getSnapshot().isReplayPending).toBe(true);
		// The successor never appears as the active run: it already ended.
		session.observeRun(null);
		expect(session.getSnapshot().isReplayPending).toBe(true);
		session.reconcilePersistedMessages([
			{ id: queuedMessage.messageId, role: "user", parts: [] },
		]);
		expect(session.getSnapshot().isReplayPending).toBe(false);
		expect(session.getSnapshot().pendingMessages.size).toBe(0);
	});

	it("does not await a successor whose message was persisted before acceptance", async () => {
		const session = createQueuedChatSession("workspace-1:chat-1");
		session.observeRun("run-1");
		const env = environment();
		env.sendMessage.mockImplementation(async () => {
			session.reconcilePersistedMessages([
				{ id: queuedMessage.messageId, role: "user", parts: [] },
			]);
			session.accept(receipt);
		});
		await session.send(replay, env);
		expect(session.getSnapshot().isReplayPending).toBe(false);
	});

	it("reports missing authentication for manual replay", async () => {
		const session = createQueuedChatSession("workspace-1:chat-1");
		const env = environment();
		env.resolveConvexToken.mockResolvedValue(null);
		await expect(
			session.send({ ...replay, origin: "manual" }, env),
		).resolves.toMatchObject({ status: "failed", accepted: false });
		expect(env.sendMessage).not.toHaveBeenCalled();
	});
	it("keeps unaccepted input recoverable when AI SDK captures a transport error", async () => {
		const session = createQueuedChatSession("workspace-1:chat-1");
		const chat = createFailingAiSdkChat();
		const result = await session.send(replay, {
			...environment(),
			sendMessage: (...args) => sendQueuedChatMessage(chat, ...args),
		});
		expect(result.status).toBe("failed");
		expect(session.getSnapshot().pendingMessages.size).toBe(0);
		expect(chat.error).toBeUndefined();
		expect(session.getSnapshot().acceptedIds.size).toBe(0);
		expect(session.getSnapshot().isReplayPending).toBe(false);
		expect(session.getSnapshot().sending).toBeNull();
	});

	it("ignores replay receipts invalidated by a request failure", async () => {
		const session = createQueuedChatSession("workspace-1:chat-1");
		const env = environment();
		env.sendMessage.mockImplementation(async () => {
			session.invalidateReplay();
			session.accept(receipt);
		});
		await session.send(replay, env);
		expect(session.getSnapshot().isReplayPending).toBe(false);
		expect(session.getSnapshot().acceptedIds.size).toBe(0);
	});
	it("keeps the app dispatch reservation when its visible consumer navigates away", async () => {
		const scope = "shared-workspace:shared-chat";
		const visible = getQueuedChatSession(scope);
		const app = getQueuedChatSession(scope);
		expect(app).toBe(visible);
		const leaveView = retainQueuedChatSession(visible);
		const leaveApp = retainQueuedChatSession(app);
		const token = deferred<string>();
		const env = environment();
		env.resolveConvexToken.mockReturnValue(token.promise);
		const sending = app.send({ ...replay, origin: "automatic" }, env);
		await expect(
			visible.send({ ...replay, origin: "manual" }, environment()),
		).resolves.toEqual({ status: "busy" });
		leaveView();
		token.resolve("token");
		await expect(sending).resolves.toEqual({ status: "sent" });
		leaveApp();
		await Promise.resolve();
		expect(getQueuedChatSession(scope)).not.toBe(app);
		retainQueuedChatSession(getQueuedChatSession(scope))();
	});
});
