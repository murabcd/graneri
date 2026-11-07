import type { UIMessage } from "ai";
import { createChatUserMessage } from "./chat-message-state";
import type { QueuedFollowUpMessage } from "./chat-queued-followups";
import { logError } from "./logger";
import {
	prepareQueuedReplayIntent,
	prepareQueuedSteerIntent,
	type QueuedChatSendMessage,
} from "./queued-chat-intent";

export type QueuedChatAcceptance = {
	queuedMessageId: string;
	type: "replay" | "steer";
};

export type QueuedChatSendIntent =
	| {
			type: "replay";
			origin: "automatic";
			queuedMessage: Extract<QueuedFollowUpMessage, { status: "queued" }>;
	  }
	| {
			type: "replay";
			origin: "manual";
			queuedMessage: QueuedFollowUpMessage;
	  }
	| {
			type: "steer";
			origin: "automatic" | "manual";
			queuedMessage: QueuedFollowUpMessage;
			runId: QueuedFollowUpMessage["runId"];
	  };

type SendEnvironment = {
	signal?: AbortSignal;
	removeSentMessage?: (messageId: string) => void;
	resolveConvexToken: () => Promise<string | null>;
	sendMessage: QueuedChatSendMessage;
};

type SendResult =
	| { status: "sent" | "busy" | "canceled" | "retry" | "requeued" }
	| { status: "failed"; error: unknown; accepted: boolean };

type SendOperation = {
	accepted: boolean;
	predecessor: string | null;
	replayVersion: number;
};

type QueueSnapshot = {
	acceptedIds: ReadonlySet<string>;
	pendingMessages: ReadonlyMap<string, UIMessage>;
	isReplayPending: boolean;
	sending: { id: string; type: "automatic_replay" | "row_action" } | null;
};

// One instance coordinates all mounted consumers of a chat scope. Requests retain this owner,
// so a late receipt cannot mutate the next chat's lifecycle.
export const createQueuedChatSession = (scopeKey: string) => {
	let connected = true;
	let connections = 0;
	let lastObservedRunId: string | null = null;
	let replayVersion = 0;
	let pendingSend: SendOperation | null = null;
	// An accepted replay blocks further replay actions until its successor run is
	// observed, or until its user message is persisted: the successor run is
	// created in the same transaction, so a persisted message with no visible
	// successor means that run already started and ended between updates.
	let replayHandoff: {
		predecessor: string | null;
		queuedMessageId: string;
	} | null = null;
	const operations = new Map<string, SendOperation>();
	const listeners = new Set<() => void>();
	let snapshot: QueueSnapshot = {
		acceptedIds: new Set(),
		pendingMessages: new Map(),
		isReplayPending: false,
		sending: null,
	};
	const publish = (change: Partial<QueueSnapshot>) => {
		snapshot = { ...snapshot, ...change };
		for (const listener of listeners) listener();
	};
	const releaseReplayHandoff = () => {
		if (!replayHandoff) return;
		replayHandoff = null;
		publish({ isReplayPending: false });
	};
	const releaseSend = (operation: SendOperation) => {
		if (pendingSend !== operation) return;
		pendingSend = null;
		publish({ sending: null });
	};
	const removePendingMessage = (id: string) => {
		if (!snapshot.pendingMessages.has(id)) return;
		const pendingMessages = new Map(snapshot.pendingMessages);
		pendingMessages.delete(id);
		publish({ pendingMessages });
	};

	return {
		scopeKey,
		getSnapshot: () => snapshot,
		subscribe: (listener: () => void) => {
			listeners.add(listener);
			return () => {
				listeners.delete(listener);
			};
		},
		connect: () => {
			connections += 1;
			connected = true;
			return () => {
				connections -= 1;
				if (connections > 0) return;
				connected = false;
				operations.clear();
				pendingSend = null;
				replayHandoff = null;
				replayVersion += 1;
				publish({
					sending: null,
					isReplayPending: false,
					pendingMessages: new Map(),
				});
			};
		},
		observeRun: (runId: string | null) => {
			if (runId === null) return;
			lastObservedRunId = runId;
			if (replayHandoff && replayHandoff.predecessor !== runId)
				releaseReplayHandoff();
		},
		invalidateReplay: () => {
			replayVersion += 1;
			releaseReplayHandoff();
		},
		reconcileAccepted: (messages: QueuedFollowUpMessage[]) => {
			for (const message of messages) {
				if (message.status === "paused") removePendingMessage(message._id);
			}
			const remaining = new Set<string>(messages.map((message) => message._id));
			const acceptedIds = new Set(
				[...snapshot.acceptedIds].filter((id) => remaining.has(id)),
			);
			if (acceptedIds.size !== snapshot.acceptedIds.size)
				publish({ acceptedIds });
		},
		reconcilePersistedMessages: (messages: UIMessage[]) => {
			const ids = new Set(messages.map((message) => message.id));
			for (const [id, message] of snapshot.pendingMessages) {
				if (!ids.has(message.id)) continue;
				removePendingMessage(id);
				if (replayHandoff?.queuedMessageId === id) releaseReplayHandoff();
			}
		},
		accept: ({ queuedMessageId, type }: QueuedChatAcceptance) => {
			if (!connected) return;
			const operation = operations.get(queuedMessageId);
			if (type === "replay") {
				if (operation && operation.replayVersion !== replayVersion) return;
				if (!operation) {
					// Without its send there is no successor to await, so the
					// handoff is not blocked; server FIFO admission still fences
					// the next replay.
					replayHandoff = null;
					logError({
						event: "client.error",
						error: new Error("Queued replay start is missing."),
						message: "Queued replay handoff invariant failed",
					});
				} else {
					// A pending message already gone was persisted with its
					// successor run, so there is nothing left to await.
					replayHandoff =
						operation.predecessor === lastObservedRunId &&
						snapshot.pendingMessages.has(queuedMessageId)
							? {
									predecessor: operation.predecessor,
									queuedMessageId,
								}
							: null;
				}
			}
			if (operation) {
				operation.accepted = true;
			}
			const releasesSend = operation !== undefined && pendingSend === operation;
			if (releasesSend) pendingSend = null;
			publish({
				acceptedIds: new Set([...snapshot.acceptedIds, queuedMessageId]),
				isReplayPending: replayHandoff !== null,
				sending: releasesSend ? null : snapshot.sending,
			});
		},
		send: async (
			intent: QueuedChatSendIntent,
			environment: SendEnvironment,
		): Promise<SendResult> => {
			if (!connected || environment.signal?.aborted)
				return { status: "canceled" };
			if (pendingSend) return { status: "busy" };
			const operation: SendOperation = {
				accepted: false,
				predecessor: lastObservedRunId,
				replayVersion,
			};
			const id = intent.queuedMessage._id;
			pendingSend = operation;
			operations.set(id, operation);
			publish({
				sending: {
					id,
					type:
						intent.type === "replay" && intent.origin === "automatic"
							? "automatic_replay"
							: "row_action",
				},
			});
			try {
				const token = await environment.resolveConvexToken();
				if (
					!connected ||
					operations.get(id) !== operation ||
					environment.signal?.aborted
				)
					return { status: "canceled" };
				if (!token && intent.type === "replay" && intent.origin === "automatic")
					return { status: "retry" };
				const prepare = {
					resolveConvexToken: async () => token,
				};
				const prepared =
					intent.type === "steer"
						? await prepareQueuedSteerIntent({
								...prepare,
								queuedMessage: intent.queuedMessage,
								activeRunId: intent.runId,
							})
						: await prepareQueuedReplayIntent({ ...prepare, ...intent });
				if (
					!connected ||
					operations.get(id) !== operation ||
					environment.signal?.aborted
				)
					return { status: "canceled" };
				const message = createChatUserMessage({
					...prepared.message,
					id: intent.queuedMessage.messageId,
				});
				publish({
					pendingMessages: new Map([
						...snapshot.pendingMessages,
						[id, message],
					]),
				});
				// Capture immediately before sending, not before asynchronous preparation.
				operation.predecessor = lastObservedRunId;
				operation.replayVersion = replayVersion;
				await environment.sendMessage(message, {
					body: prepared.body,
				});
				if (intent.type === "steer" && !operation.accepted) {
					// The run ended before the steer reached it. The server kept the
					// message queued, so it is sent as the next turn instead.
					environment.removeSentMessage?.(message.id);
					return { status: "requeued" };
				}
				return { status: "sent" };
			} catch (error) {
				if (!operation.accepted) {
					removePendingMessage(id);
					environment.removeSentMessage?.(intent.queuedMessage.messageId);
				}
				return { status: "failed", error, accepted: operation.accepted };
			} finally {
				if (operations.get(id) === operation) operations.delete(id);
				releaseSend(operation);
			}
		},
	};
};

export type QueuedChatSession = ReturnType<typeof createQueuedChatSession>;
