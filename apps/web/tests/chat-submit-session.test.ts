import { CHAT_MODE } from "@workspace/ai/chat-mode";
import { describe, expect, it, vi } from "vitest";
import type { QueuedFollowUpMessage } from "@/lib/chat-queued-followups";
import { ChatStopFence } from "@/lib/chat-request-coordinator";
import type { AdmitQueuedChatTurn } from "@/lib/chat-submit-session";
import {
	removeChatMessageById,
	submitChatTurn,
} from "@/lib/chat-submit-session";
import type { Id } from "../../../convex/_generated/dataModel";

const workspaceId = "workspace-1" as Id<"workspaces">;
const runId = "run-1" as Id<"assistantRuns">;

const createCurrentRunAdmission = (
	admitQueuedMessage: AdmitQueuedChatTurn = vi.fn(),
) => ({
	admitQueuedMessage,
	beginDirectSubmission: vi.fn(),
	completeQueuedAdmission: vi.fn(),
	status: "current_run" as const,
});

const createQueuedFollowUpMessage = (text: string): QueuedFollowUpMessage =>
	({
		_id: "queued-message-1" as Id<"assistantQueuedMessages">,
		_creationTime: 1,
		chatId: "chat-doc-1" as Id<"chats">,
		createdAt: 1,
		messageId: "queued-user-message-1",
		ownerTokenIdentifier: "owner",
		filesJson: "[]",
		requestBodyJson: JSON.stringify({
			chatMode: CHAT_MODE.DEFAULT,
			localCapabilitySession: null,
			model: "gpt-5",
			timezone: "UTC",
		}),
		runId,
		status: "queued",
		text,
		updatedAt: 1,
		workspaceId,
	}) as QueuedFollowUpMessage;

describe("chat submit session", () => {
	it("does not publish or send a turn stopped while its request body is being prepared", async () => {
		const controller = new AbortController();
		let finishPreparation!: (
			body: Awaited<
				ReturnType<Parameters<typeof submitChatTurn>[0]["buildRequestBody"]>
			>,
		) => void;
		const body = new Promise<
			Awaited<
				ReturnType<Parameters<typeof submitChatTurn>[0]["buildRequestBody"]>
			>
		>((resolve) => {
			finishPreparation = resolve;
		});
		const sendMessage = vi.fn();
		const onOptimisticMessage = vi.fn();
		const onRequestPrepared = vi.fn();
		const pending = submitChatTurn({
			signal: controller.signal,
			attachedFiles: [],
			buildRequestBody: () => body,
			chatId: "chat",
			currentRunAdmission: {
				beginDirectSubmission: vi.fn(),
				completeQueuedAdmission: vi.fn(),
				status: "direct",
			},
			activeRun: null,
			editingMessageId: null,
			enqueueQueuedMessage: vi.fn(),
			enqueueStoppedFollowUp: vi.fn(),
			keepUnsentTurn: vi.fn(),
			onOptimisticMessage,
			onRequestPrepared,
			sendMessage,
			text: "Keep my draft",
			workspaceId,
		});
		controller.abort();
		finishPreparation({
			chatMode: CHAT_MODE.DEFAULT,
			convexToken: "token",
			localCapabilitySession: null,
			model: "gpt-6-luna",
			reasoningEffort: "low",
			serviceTier: "priority",
			webSearchEnabled: false,
			timezone: "UTC",
			recipeSlug: null,
			workspaceId,
			mentions: [],
			projectId: null,
			selectedSourceIds: [],
		});
		await expect(pending).resolves.toEqual({ status: "canceled" });
		expect(sendMessage).not.toHaveBeenCalled();
		expect(onOptimisticMessage).not.toHaveBeenCalled();
		expect(onRequestPrepared).not.toHaveBeenCalled();
	});

	it("keeps a turn Stop interrupted before it was sent behind the stopped run", async () => {
		const controller = new AbortController();
		controller.abort(new ChatStopFence(Promise.resolve([runId])));
		const sendMessage = vi.fn();
		const completeQueuedAdmission = vi.fn();
		const enqueueStoppedFollowUp = vi.fn(async () => true);
		const result = await submitChatTurn({
			signal: controller.signal,
			attachedFiles: [],
			buildRequestBody: async () => ({
				localCapabilitySession: null,
				model: "gpt-5",
			}),
			chatId: "chat-1",
			currentRunAdmission: {
				beginDirectSubmission: vi.fn(),
				completeQueuedAdmission,
				status: "direct",
			},
			activeRun: null,
			editingMessageId: null,
			enqueueQueuedMessage: vi.fn(),
			enqueueStoppedFollowUp,
			keepUnsentTurn: vi.fn(),
			onOptimisticMessage: vi.fn(),
			onRequestPrepared: vi.fn(),
			sendMessage,
			text: "Follow-up",
			workspaceId,
		});
		expect(result).toEqual({ status: "queued" });
		expect(enqueueStoppedFollowUp).toHaveBeenCalledExactlyOnceWith({
			chatId: "chat-1",
			message: expect.objectContaining({ text: "Follow-up" }),
			stoppedRunIds: [runId],
			workspaceId,
		});
		expect(completeQueuedAdmission).toHaveBeenCalledOnce();
		expect(sendMessage).not.toHaveBeenCalled();
	});

	it.each([
		{ case: "Stop stopped no run", stoppedRunIds: [], enqueue: vi.fn() },
		{
			case: "the server refused to queue it",
			stoppedRunIds: [runId],
			enqueue: vi.fn(async () => {
				throw new Error("ASSISTANT_QUEUE_FULL");
			}),
		},
	])("keeps a stopped turn unsent when $case", async ({
		enqueue,
		stoppedRunIds,
	}) => {
		const text = "Unsent";
		const controller = new AbortController();
		controller.abort(new ChatStopFence(Promise.resolve(stoppedRunIds)));
		const enqueueStoppedFollowUp = enqueue;
		const keepUnsentTurn = vi.fn();
		const sendMessage = vi.fn();
		const file = {
			filename: "a.txt",
			id: "attachment-a",
			mediaType: "text/plain",
			providerMetadata: { graneri: { sizeBytes: 1, storageId: "storage-a" } },
			type: "file" as const,
			uploadStatus: "ready" as const,
			url: "https://files.test/a",
		};
		await expect(
			submitChatTurn({
				signal: controller.signal,
				attachedFiles: [file],
				buildRequestBody: async () => ({
					localCapabilitySession: null,
					model: "gpt-5",
				}),
				chatId: "chat-1",
				currentRunAdmission: {
					beginDirectSubmission: vi.fn(),
					completeQueuedAdmission: vi.fn(),
					status: "direct",
				},
				activeRun: null,
				editingMessageId: null,
				enqueueQueuedMessage: vi.fn(),
				enqueueStoppedFollowUp,
				keepUnsentTurn,
				onOptimisticMessage: vi.fn(),
				onRequestPrepared: vi.fn(),
				sendMessage,
				text,
				workspaceId,
			}),
		).resolves.toEqual({ status: "unsent" });
		expect(keepUnsentTurn).toHaveBeenCalledExactlyOnceWith(
			expect.objectContaining({
				files: [expect.objectContaining({ filename: "a.txt" })],
				messageId: expect.any(String),
				text,
			}),
			{ body: expect.objectContaining({ model: "gpt-5" }) },
		);
		// A refused row is kept under the id it was offered with.
		const offered = enqueue.mock.calls[0]?.[0];
		if (offered) {
			expect(keepUnsentTurn.mock.calls[0]?.[0].messageId).toBe(
				offered.message.messageId,
			);
		}
		expect(sendMessage).not.toHaveBeenCalled();
	});

	it("keeps a stopped turn unsent when a newer run took the stopped one's place", async () => {
		const controller = new AbortController();
		controller.abort(new ChatStopFence(Promise.resolve([runId])));
		const keepUnsentTurn = vi.fn();
		await expect(
			submitChatTurn({
				signal: controller.signal,
				attachedFiles: [],
				buildRequestBody: async () => ({
					localCapabilitySession: null,
					model: "gpt-5",
				}),
				chatId: "chat-1",
				currentRunAdmission: {
					beginDirectSubmission: vi.fn(),
					completeQueuedAdmission: vi.fn(),
					status: "direct",
				},
				activeRun: null,
				editingMessageId: null,
				enqueueQueuedMessage: vi.fn(),
				enqueueStoppedFollowUp: async () => false,
				keepUnsentTurn,
				onOptimisticMessage: vi.fn(),
				onRequestPrepared: vi.fn(),
				sendMessage: vi.fn(),
				text: "Follow-up",
				workspaceId,
			}),
		).resolves.toEqual({ status: "unsent" });
		expect(keepUnsentTurn).toHaveBeenCalledOnce();
	});

	it("leaves a follow-up queued when Stop lands after it was saved, without steering it", async () => {
		const controller = new AbortController();
		const onQueuedMessageSaved = vi.fn();
		const enqueueStoppedFollowUp = vi.fn(async () => true);
		const keepUnsentTurn = vi.fn();
		await expect(
			submitChatTurn({
				signal: controller.signal,
				attachedFiles: [],
				buildRequestBody: async () => ({
					localCapabilitySession: null,
					model: "gpt-5",
				}),
				chatId: "chat-1",
				currentRunAdmission: createCurrentRunAdmission(),
				activeRun: { _id: runId },
				editingMessageId: null,
				enqueueQueuedMessage: async () => {
					// The row is saved; Stop lands before the steer callback.
					controller.abort(new ChatStopFence(Promise.resolve([runId])));
					return createQueuedFollowUpMessage("Follow-up");
				},
				enqueueStoppedFollowUp,
				keepUnsentTurn,
				onOptimisticMessage: vi.fn(),
				onQueuedMessageSaved,
				onRequestPrepared: vi.fn(),
				sendMessage: vi.fn(),
				text: "Follow-up",
				workspaceId,
			}),
		).resolves.toEqual({ status: "queued" });
		// The saved row stays where it is, and the stop pauses it on the server.
		expect(onQueuedMessageSaved).not.toHaveBeenCalled();
		expect(enqueueStoppedFollowUp).not.toHaveBeenCalled();
		expect(keepUnsentTurn).not.toHaveBeenCalled();
	});

	it("sends a prepared turn with an optimistic message", async () => {
		const optimisticMessages: unknown[] = [];
		const preparedRequests: unknown[] = [];
		const events: string[] = [];
		const sendMessage = vi.fn(async () => undefined);

		const result = await submitChatTurn({
			signal: new AbortController().signal,
			attachedFiles: [
				{
					id: "attachment-1",
					type: "file",
					mediaType: "text/plain",
					filename: "notes.txt",
					url: "convex://file",
					uploadStatus: "ready",
				},
			],
			buildRequestBody: async () => ({
				convexToken: "token",
				localCapabilitySession: null,
				model: "gpt-5",
				timezone: "UTC",
			}),
			chatId: "chat-1",
			currentRunAdmission: {
				beginDirectSubmission: vi.fn(),
				completeQueuedAdmission: vi.fn(),
				status: "direct",
			},
			activeRun: null,
			editingMessageId: null,
			enqueueQueuedMessage: vi.fn(),
			enqueueStoppedFollowUp: vi.fn(),
			keepUnsentTurn: vi.fn(),
			metadata: {
				recipe: { name: "Review", slug: "review" },
				recipeOnly: false,
			},
			onOptimisticMessage: (message) => {
				events.push("optimistic");
				optimisticMessages.push(message);
			},
			onRequestPrepared: (request) => {
				events.push("prepared");
				preparedRequests.push(request);
			},
			sendMessage,
			text: "Summarize this",
			workspaceId,
		});

		expect(result.status).toBe("sent");
		expect(events).toEqual(["prepared", "optimistic"]);
		expect(optimisticMessages).toHaveLength(1);
		expect(preparedRequests).toEqual([
			{
				localCapabilitySession: null,
				requestBody: {
					convexToken: "token",
					localCapabilitySession: null,
					model: "gpt-5",
					timezone: "UTC",
				},
			},
		]);
		expect(sendMessage).toHaveBeenCalledWith(
			expect.objectContaining({
				files: [
					expect.objectContaining({
						filename: "notes.txt",
						mediaType: "text/plain",
						type: "file",
						url: "convex://file",
					}),
				],
				metadata: {
					recipe: { name: "Review", slug: "review" },
					recipeOnly: false,
				},
				text: "Summarize this",
			}),
			{
				body: {
					convexToken: "token",
					localCapabilitySession: null,
					model: "gpt-5",
					timezone: "UTC",
				},
			},
		);
	});

	it("admits uploaded attachments while the active run is uncertain", async () => {
		const buildRequestBody = vi.fn(async () => ({
			convexToken: "token",
			localCapabilitySession: null,
			model: "gpt-5",
			timezone: "UTC",
		}));
		const admitQueuedMessage = vi.fn(async () => ({
			status: "queued" as const,
			queuedMessage: createQueuedFollowUpMessage("Use this file"),
		}));
		const enqueueQueuedMessage = vi.fn();
		const onOptimisticMessage = vi.fn();
		const onRequestPrepared = vi.fn();
		const sendMessage = vi.fn();

		const result = await submitChatTurn({
			signal: new AbortController().signal,
			attachedFiles: [
				{
					id: "attachment-1",
					type: "file",
					mediaType: "text/plain",
					filename: "notes.txt",
					url: "https://storage.test/file",
					providerMetadata: { graneri: { storageId: "file-1", sizeBytes: 10 } },
					uploadStatus: "ready",
				},
			],
			buildRequestBody,
			chatId: "chat-1",
			currentRunAdmission: createCurrentRunAdmission(admitQueuedMessage),
			activeRun: null,
			editingMessageId: null,
			enqueueQueuedMessage,
			enqueueStoppedFollowUp: vi.fn(),
			keepUnsentTurn: vi.fn(),
			onOptimisticMessage,
			onRequestPrepared,
			sendMessage,
			text: "Use this file",
			workspaceId,
		});

		expect(result).toEqual({ status: "queued" });
		expect(
			JSON.parse(admitQueuedMessage.mock.calls[0][0].message.filesJson),
		).toMatchObject([
			{
				filename: "notes.txt",
				providerMetadata: { graneri: { storageId: "file-1" } },
			},
		]);
		expect(buildRequestBody).toHaveBeenCalledOnce();
		expect(admitQueuedMessage).toHaveBeenCalledOnce();
		expect(enqueueQueuedMessage).not.toHaveBeenCalled();
		expect(onOptimisticMessage).not.toHaveBeenCalled();
		expect(onRequestPrepared).toHaveBeenCalledOnce();
		expect(sendMessage).not.toHaveBeenCalled();
	});

	it("prepares an edited submission before sending without an optimistic message", async () => {
		const events: string[] = [];
		let editingMessageId: string | null = "message-1";
		const onOptimisticMessage = vi.fn();
		const sendMessage = vi.fn(async () => {
			events.push("sent");
		});

		await submitChatTurn({
			signal: new AbortController().signal,
			attachedFiles: [],
			buildRequestBody: async () => ({
				localCapabilitySession: null,
				model: "gpt-5",
			}),
			chatId: "chat-1",
			currentRunAdmission: {
				beginDirectSubmission: vi.fn(),
				completeQueuedAdmission: vi.fn(),
				status: "direct",
			},
			activeRun: null,
			editingMessageId,
			enqueueQueuedMessage: vi.fn(),
			enqueueStoppedFollowUp: vi.fn(),
			keepUnsentTurn: vi.fn(),
			onOptimisticMessage,
			onRequestPrepared: () => {
				editingMessageId = null;
				events.push("prepared");
			},
			sendMessage,
			text: "Edited message",
			workspaceId,
		});

		expect(editingMessageId).toBeNull();
		expect(events).toEqual(["prepared", "sent"]);
		expect(onOptimisticMessage).not.toHaveBeenCalled();
		expect(sendMessage).toHaveBeenCalledWith(
			expect.objectContaining({
				messageId: "message-1",
				text: "Edited message",
			}),
			expect.anything(),
		);
	});

	it("queues follow-ups against the visible active run", async () => {
		const enqueueQueuedMessage = vi.fn(async ({ message }) =>
			createQueuedFollowUpMessage(message.text),
		);
		const sendMessage = vi.fn();
		const onOptimisticMessage = vi.fn();

		const result = await submitChatTurn({
			signal: new AbortController().signal,
			attachedFiles: [],
			buildRequestBody: async () => ({
				convexToken: "token",
				localCapabilitySession: null,
				model: "gpt-5",
				timezone: "UTC",
			}),
			chatId: "chat-1",
			currentRunAdmission: createCurrentRunAdmission(),
			activeRun: { _id: runId },
			editingMessageId: null,
			enqueueQueuedMessage,
			enqueueStoppedFollowUp: vi.fn(),
			keepUnsentTurn: vi.fn(),
			onOptimisticMessage,
			onRequestPrepared: () => undefined,
			sendMessage,
			text: "Follow up",
			workspaceId,
		});

		expect(result.status).toBe("queued");
		expect(sendMessage).not.toHaveBeenCalled();
		expect(onOptimisticMessage).not.toHaveBeenCalled();
		expect(enqueueQueuedMessage).toHaveBeenCalledWith(
			expect.objectContaining({
				chatId: "chat-1",
				runId,
				workspaceId,
				message: expect.objectContaining({
					text: "Follow up",
				}),
			}),
		);
	});

	it("continues a waiting run immediately for a human decision", async () => {
		const enqueueQueuedMessage = vi.fn();
		const onOptimisticMessage = vi.fn();
		const sendMessage = vi.fn(async () => undefined);

		const result = await submitChatTurn({
			signal: new AbortController().signal,
			attachedFiles: [],
			buildRequestBody: async () => ({
				convexToken: "token",
				localCapabilitySession: null,
				model: "gpt-5",
				timezone: "UTC",
			}),
			chatId: "chat-1",
			continueRunId: runId,
			currentRunAdmission: {
				beginDirectSubmission: vi.fn(),
				completeQueuedAdmission: vi.fn(),
				status: "direct",
			},
			activeRun: { _id: runId },
			editingMessageId: null,
			enqueueQueuedMessage,
			enqueueStoppedFollowUp: vi.fn(),
			keepUnsentTurn: vi.fn(),
			onOptimisticMessage,
			onRequestPrepared: () => undefined,
			sendMessage,
			text: "Current note",
			workspaceId,
		});

		expect(result.status).toBe("sent");
		expect(enqueueQueuedMessage).not.toHaveBeenCalled();
		expect(onOptimisticMessage).toHaveBeenCalledWith(
			expect.objectContaining({
				parts: [{ text: "Current note", type: "text" }],
				role: "user",
			}),
		);
		expect(sendMessage).toHaveBeenCalledWith(
			expect.objectContaining({ text: "Current note" }),
			{
				body: {
					continueRunId: runId,
					convexToken: "token",
					localCapabilitySession: null,
					model: "gpt-5",
					timezone: "UTC",
				},
			},
		);
	});

	it("queues follow-ups against the durable active run", async () => {
		const enqueueQueuedMessage = vi.fn(async ({ message }) =>
			createQueuedFollowUpMessage(message.text),
		);
		const sendMessage = vi.fn();
		const onOptimisticMessage = vi.fn();
		const onQueuedMessageSaved = vi.fn();

		const result = await submitChatTurn({
			signal: new AbortController().signal,
			attachedFiles: [],
			buildRequestBody: async () => ({
				convexToken: "token",
				localCapabilitySession: null,
				model: "gpt-5",
				timezone: "UTC",
			}),
			chatId: "chat-1",
			currentRunAdmission: createCurrentRunAdmission(),
			editingMessageId: null,
			enqueueQueuedMessage,
			enqueueStoppedFollowUp: vi.fn(),
			keepUnsentTurn: vi.fn(),
			onOptimisticMessage,
			onQueuedMessageSaved,
			onRequestPrepared: () => undefined,
			activeRun: { _id: runId },
			sendMessage,
			text: "Follow up while first answer streams",
			workspaceId,
		});

		expect(result.status).toBe("queued");
		expect(sendMessage).not.toHaveBeenCalled();
		expect(onOptimisticMessage).not.toHaveBeenCalled();
		expect(enqueueQueuedMessage).toHaveBeenCalledWith(
			expect.objectContaining({
				chatId: "chat-1",
				runId,
				workspaceId,
				message: expect.objectContaining({
					text: "Follow up while first answer streams",
				}),
			}),
		);
		expect(onQueuedMessageSaved).toHaveBeenCalledWith({
			queuedMessage: expect.objectContaining({
				_id: "queued-message-1",
				runId,
				status: "queued",
				text: "Follow up while first answer streams",
			}),
		});
	});

	it("atomically queues an uncertain follow-up when the server still owns an active run", async () => {
		const queuedMessage = createQueuedFollowUpMessage(
			"Follow up before the active run query catches up",
		);
		const admitQueuedMessage = vi.fn(async () => ({
			status: "queued" as const,
			queuedMessage,
		}));
		const enqueueQueuedMessage = vi.fn();
		const sendMessage = vi.fn();
		const onOptimisticMessage = vi.fn();
		const onQueuedMessageSaved = vi.fn();

		const result = await submitChatTurn({
			signal: new AbortController().signal,
			followUpBehaviorOverride: "steer",
			attachedFiles: [],
			buildRequestBody: async () => ({
				convexToken: "token",
				localCapabilitySession: null,
				model: "gpt-5",
				timezone: "UTC",
			}),
			chatId: "chat-1",
			currentRunAdmission: createCurrentRunAdmission(admitQueuedMessage),
			activeRun: null,
			editingMessageId: null,
			enqueueQueuedMessage,
			enqueueStoppedFollowUp: vi.fn(),
			keepUnsentTurn: vi.fn(),
			onOptimisticMessage,
			onQueuedMessageSaved,
			onRequestPrepared: () => undefined,
			sendMessage,
			text: "Follow up before the active run query catches up",
			workspaceId,
		});

		expect(result.status).toBe("queued");
		expect(admitQueuedMessage).toHaveBeenCalledWith(
			expect.objectContaining({
				chatId: "chat-1",
				workspaceId,
				message: expect.objectContaining({
					text: "Follow up before the active run query catches up",
				}),
			}),
		);
		expect(enqueueQueuedMessage).not.toHaveBeenCalled();
		expect(sendMessage).not.toHaveBeenCalled();
		expect(onOptimisticMessage).not.toHaveBeenCalled();
		expect(onQueuedMessageSaved).toHaveBeenCalledWith({
			followUpBehaviorOverride: "steer",
			queuedMessage,
		});
	});

	it("waits for queued-message handoff work before completing submission", async () => {
		const queuedMessage = createQueuedFollowUpMessage("Steer after admission");
		const admitQueuedMessage = vi.fn(async () => ({
			status: "queued" as const,
			queuedMessage,
		}));
		let finishHandoff: (() => void) | undefined;
		const onQueuedMessageSaved = vi.fn(
			() =>
				new Promise<void>((resolve) => {
					finishHandoff = resolve;
				}),
		);
		let didComplete = false;

		const submission = submitChatTurn({
			signal: new AbortController().signal,
			attachedFiles: [],
			buildRequestBody: async () => ({
				convexToken: "token",
				localCapabilitySession: null,
				model: "gpt-5",
				timezone: "UTC",
			}),
			chatId: "chat-1",
			currentRunAdmission: createCurrentRunAdmission(admitQueuedMessage),
			activeRun: null,
			editingMessageId: null,
			enqueueQueuedMessage: vi.fn(),
			enqueueStoppedFollowUp: vi.fn(),
			keepUnsentTurn: vi.fn(),
			onOptimisticMessage: vi.fn(),
			onQueuedMessageSaved,
			onRequestPrepared: () => undefined,
			sendMessage: vi.fn(),
			text: "Steer after admission",
			workspaceId,
		}).then((result) => {
			didComplete = true;
			return result;
		});

		await vi.waitFor(() => expect(onQueuedMessageSaved).toHaveBeenCalledOnce());
		expect(didComplete).toBe(false);

		finishHandoff?.();
		await expect(submission).resolves.toEqual({ status: "queued" });
		expect(didComplete).toBe(true);
	});

	it("normal-sends an uncertain follow-up only after the server reports no active run", async () => {
		const admitQueuedMessage = vi.fn(async () => ({
			status: "no_active" as const,
		}));
		const sendMessage = vi.fn(async () => undefined);
		const onOptimisticMessage = vi.fn();

		const result = await submitChatTurn({
			signal: new AbortController().signal,
			attachedFiles: [],
			buildRequestBody: async () => ({
				convexToken: "token",
				localCapabilitySession: null,
				model: "gpt-5",
				timezone: "UTC",
			}),
			chatId: "chat-1",
			currentRunAdmission: createCurrentRunAdmission(admitQueuedMessage),
			activeRun: null,
			editingMessageId: null,
			enqueueQueuedMessage: vi.fn(),
			enqueueStoppedFollowUp: vi.fn(),
			keepUnsentTurn: vi.fn(),
			onOptimisticMessage,
			onRequestPrepared: () => undefined,
			sendMessage,
			text: "Follow up after actual completion",
			workspaceId,
		});

		expect(result.status).toBe("sent");
		expect(admitQueuedMessage).toHaveBeenCalledOnce();
		expect(onOptimisticMessage).toHaveBeenCalledWith(
			expect.objectContaining({
				id: expect.not.stringMatching(/^queued-/),
				role: "user",
			}),
		);
		expect(sendMessage).toHaveBeenCalledWith(
			expect.objectContaining({
				messageId: expect.not.stringMatching(/^queued-/),
				text: "Follow up after actual completion",
			}),
			expect.anything(),
		);
	});

	it("re-admits server-authoritatively when the exact active run becomes stale", async () => {
		const queuedMessage = createQueuedFollowUpMessage(
			"Follow up after completion",
		);
		const admitQueuedMessage = vi.fn(async () => ({
			queuedMessage,
			status: "queued" as const,
		}));
		const enqueueQueuedMessage = vi.fn(async () => {
			throw new Error(
				'[Request ID: test] Server Error Uncaught ConvexError: {"code":"ASSISTANT_RUN_NOT_ACTIVE","message":"Assistant run is not active."}',
			);
		});
		const sendMessage = vi.fn(async () => undefined);
		const onOptimisticMessage = vi.fn();
		const onQueuedMessageSaved = vi.fn();

		const result = await submitChatTurn({
			signal: new AbortController().signal,
			attachedFiles: [],
			buildRequestBody: async () => ({
				convexToken: "token",
				localCapabilitySession: null,
				model: "gpt-5",
				timezone: "UTC",
			}),
			chatId: "chat-1",
			currentRunAdmission: createCurrentRunAdmission(admitQueuedMessage),
			activeRun: { _id: runId },
			editingMessageId: null,
			enqueueQueuedMessage,
			enqueueStoppedFollowUp: vi.fn(),
			keepUnsentTurn: vi.fn(),
			onOptimisticMessage,
			onQueuedMessageSaved,
			onRequestPrepared: () => undefined,
			sendMessage,
			text: "Follow up after completion",
			workspaceId,
		});

		expect(result.status).toBe("queued");
		expect(enqueueQueuedMessage).toHaveBeenCalledOnce();
		expect(admitQueuedMessage).toHaveBeenCalledOnce();
		expect(onQueuedMessageSaved).toHaveBeenCalledWith({
			queuedMessage,
		});
		expect(onOptimisticMessage).not.toHaveBeenCalled();
		expect(sendMessage).not.toHaveBeenCalled();
	});

	it("preserves non-stale active enqueue failures", async () => {
		const enqueueError = new Error("Queued message belongs to another chat.");
		const enqueueQueuedMessage = vi.fn(async () => {
			throw enqueueError;
		});

		await expect(
			submitChatTurn({
				signal: new AbortController().signal,
				attachedFiles: [],
				buildRequestBody: async () => ({
					convexToken: "token",
					localCapabilitySession: null,
					model: "gpt-5",
					timezone: "UTC",
				}),
				chatId: "chat-1",
				currentRunAdmission: createCurrentRunAdmission(),
				activeRun: { _id: runId },
				editingMessageId: null,
				enqueueQueuedMessage,
				enqueueStoppedFollowUp: vi.fn(),
				keepUnsentTurn: vi.fn(),
				onOptimisticMessage: vi.fn(),
				onRequestPrepared: () => undefined,
				sendMessage: vi.fn(),
				text: "Invalid queued follow up",
				workspaceId,
			}),
		).rejects.toBe(enqueueError);
	});

	it("sends the canonical request body when active state is stale", async () => {
		const preparedRequests: unknown[] = [];
		const sendMessage = vi.fn(async () => undefined);

		const result = await submitChatTurn({
			signal: new AbortController().signal,
			attachedFiles: [],
			buildRequestBody: async () => ({
				convexToken: "token",
				localCapabilitySession: null,
				model: "gpt-5",
				timezone: "UTC",
			}),
			chatId: "chat-1",
			currentRunAdmission: {
				beginDirectSubmission: vi.fn(),
				completeQueuedAdmission: vi.fn(),
				status: "direct",
			},
			activeRun: null,
			editingMessageId: null,
			enqueueQueuedMessage: vi.fn(),
			enqueueStoppedFollowUp: vi.fn(),
			keepUnsentTurn: vi.fn(),
			onOptimisticMessage: vi.fn(),
			onRequestPrepared: (request) => {
				preparedRequests.push(request);
			},
			sendMessage,
			text: "Send with the canonical request shape",
			workspaceId,
		});

		expect(result.status).toBe("sent");
		expect(preparedRequests).toEqual([
			{
				localCapabilitySession: null,
				requestBody: {
					convexToken: "token",
					localCapabilitySession: null,
					model: "gpt-5",
					timezone: "UTC",
				},
			},
		]);
		expect(sendMessage).toHaveBeenCalledWith(
			expect.objectContaining({
				text: "Send with the canonical request shape",
			}),
			{ body: preparedRequests[0]?.requestBody },
		);
	});

	it("removes optimistic messages by id", () => {
		expect(
			removeChatMessageById(
				[
					{ id: "keep", role: "user", parts: [] },
					{ id: "remove", role: "user", parts: [] },
				],
				"remove",
			),
		).toEqual([{ id: "keep", role: "user", parts: [] }]);
	});
});
