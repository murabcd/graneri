import { Chat } from "@ai-sdk/react";
import { act, renderHook, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import {
	type ChatTurnAdmission,
	useChatTurnAdmission,
} from "@/hooks/use-chat-turn-admission";
import type { AttachableAssistantRun } from "@/lib/attachable-assistant-run";
import type { QueuedFollowUpMessage } from "@/lib/chat-queued-followups";
import { ChatStopFence } from "@/lib/chat-request-coordinator";
import { sendChatMessage } from "@/lib/chat-send";
import { holdBackOnFailure, submitChatTurn } from "@/lib/chat-submit-session";
import { ChatSendUnconfirmedError } from "@/lib/resumable-chat-transport";
import type { Id } from "../../../convex/_generated/dataModel";

const attachedRunFixture = {
	_id: "run-1" as Id<"assistantRuns">,
	assistantMessageId: "assistant-1",
	chatId: "chat-1" as Id<"chats">,
	createdAt: 1,
	lastHeartbeatAt: 1,
	lastProgressAt: 1,
	leaseExpiresAt: 2,
	ownerTokenIdentifier: "owner",
	producer: "web",
	status: "running",
	updatedAt: 1,
	workspaceId: "workspace-1" as Id<"workspaces">,
} satisfies AttachableAssistantRun;

const queuedMessage = {
	_id: "queued-1" as Id<"assistantQueuedMessages">,
	_creationTime: 1,
	chatId: "chat-1" as Id<"chats">,
	claimVersion: 0,
	createdAt: 1,
	messageId: "message-c",
	ownerTokenIdentifier: "owner",
	filesJson: "[]",
	requestBodyJson: "{}",
	runId: attachedRunFixture._id,
	status: "queued",
	text: "C",
	updatedAt: 1,
	workspaceId: attachedRunFixture.workspaceId,
} satisfies QueuedFollowUpMessage;

// Models a turn that sends: it is marked as sent when it dispatches.
const markSent = (admission: ChatTurnAdmission) => {
	if (admission.status !== "canceled") admission.beginDirectSubmission();
	return admission.status;
};
const dispatch = async (admission: ChatTurnAdmission) => markSent(admission);

describe("useChatTurnAdmission", () => {
	it("cancels waiting admissions and lets a later send start without waiting for the stopped preparation", async () => {
		const { result } = renderHook(() =>
			useChatTurnAdmission({
				activeRun: null,
				isAiRequestPending: false,
				scopeKey: "chat",
			}),
		);
		let finishFirst!: () => void;
		const first = result.current.runTurnAdmission(
			() =>
				new Promise<void>((resolve) => {
					finishFirst = resolve;
				}),
		);
		await act(() => Promise.resolve());
		const waiting = result.current.runTurnAdmission(
			async (admission) => admission.status,
		);
		act(() => result.current.cancelPendingAdmissions());
		await expect(waiting).resolves.toBe("canceled");
		await expect(
			result.current.runTurnAdmission(async (admission) => admission.status),
		).resolves.toBe("direct");
		finishFirst();
		await first;
	});

	it("keeps every follow-up waiting behind an in-flight send when Stop is pressed, in order", async () => {
		const { result } = renderHook(() =>
			useChatTurnAdmission({
				activeRun: null,
				isAiRequestPending: false,
				scopeKey: "chat-1",
			}),
		);
		let finishFirst!: () => void;
		const firstStream = new Promise<void>((resolve) => {
			finishFirst = resolve;
		});
		const sentTexts: string[] = [];
		const keptTexts: string[] = [];
		const preparations: AbortController[] = [];
		const submit = (text: string) => {
			const controller = new AbortController();
			preparations.push(controller);
			return result.current.runTurnAdmission((admission) =>
				submitChatTurn({
					signal: controller.signal,
					attachedFiles: [],
					buildRequestBody: async () => ({
						localCapabilitySession: null,
						model: "gpt-6-luna",
					}),
					chatId: "chat-1",
					currentRunAdmission:
						admission.status === "current_run"
							? { ...admission, admitQueuedMessage: vi.fn() }
							: admission,
					activeRun: null,
					editingMessageId: null,
					enqueueQueuedMessage: vi.fn(),
					enqueueStoppedFollowUp: async ({ message, stoppedRunIds }) => {
						expect(stoppedRunIds).toEqual([attachedRunFixture._id]);
						keptTexts.push(message.text);
						return true;
					},
					keepUnsentTurn: vi.fn(),
					onOptimisticMessage: vi.fn(),
					onRequestPrepared: vi.fn(),
					sendMessage: ({ text: sentText }) => {
						sentTexts.push(sentText);
						return firstStream;
					},
					text,
					workspaceId: attachedRunFixture.workspaceId,
				}),
			);
		};

		const first = submit("A");
		await waitFor(() => expect(sentTexts).toEqual(["A"]));
		const followUps = [submit("B"), submit("C"), submit("D")];
		// Stop: the dispatched send's run is stopped; every turn still being
		// prepared or admitted learns that run.
		const fence = new ChatStopFence(Promise.resolve([attachedRunFixture._id]));
		for (const controller of preparations.slice(1)) controller.abort(fence);
		finishFirst();

		await expect(first).resolves.toEqual({ status: "sent" });
		await expect(Promise.all(followUps)).resolves.toEqual([
			{ status: "queued" },
			{ status: "queued" },
			{ status: "queued" },
		]);
		expect(keptTexts).toEqual(["B", "C", "D"]);
		expect(sentTexts).toEqual(["A"]);
		// The chain is released: a send after Stop is admitted, not stopped.
		await expect(
			result.current.runTurnAdmission(async (admission) => admission.status),
		).resolves.not.toBe("canceled");
	});

	it("keeps every follow-up unsent and in order when Stop stopped no run", async () => {
		const { result } = renderHook(() =>
			useChatTurnAdmission({
				activeRun: null,
				isAiRequestPending: false,
				scopeKey: "chat-2",
			}),
		);
		let failFirst!: (error: Error) => void;
		const firstSend = new Promise<never>((_, reject) => {
			failFirst = reject;
		});
		const unsentTexts: string[] = [];
		const preparations: AbortController[] = [];
		const submit = (text: string) => {
			const controller = new AbortController();
			preparations.push(controller);
			return result.current.runTurnAdmission((admission) =>
				submitChatTurn({
					signal: controller.signal,
					attachedFiles: [],
					buildRequestBody: async () => ({
						localCapabilitySession: null,
						model: "gpt-6-luna",
					}),
					chatId: "chat-2",
					currentRunAdmission:
						admission.status === "current_run"
							? { ...admission, admitQueuedMessage: vi.fn() }
							: admission,
					activeRun: null,
					editingMessageId: null,
					enqueueQueuedMessage: vi.fn(),
					enqueueStoppedFollowUp: vi.fn(),
					keepUnsentTurn: (message) => {
						unsentTexts.push(message.text);
					},
					onOptimisticMessage: vi.fn(),
					onRequestPrepared: vi.fn(),
					sendMessage: () => firstSend,
					text,
					workspaceId: attachedRunFixture.workspaceId,
				}),
			);
		};

		const first = submit("A");
		void first.catch(() => undefined);
		await act(() => Promise.resolve());
		const followUps = [submit("B"), submit("C"), submit("D")];
		// The first send never reached the server, so Stop stopped no run.
		const fence = new ChatStopFence(Promise.resolve([]));
		for (const controller of preparations.slice(1)) controller.abort(fence);
		failFirst(new ChatSendUnconfirmedError("upstream_unreachable", null));

		await expect(first).rejects.toBeInstanceOf(ChatSendUnconfirmedError);
		await expect(Promise.all(followUps)).resolves.toEqual([
			{ status: "unsent" },
			{ status: "unsent" },
			{ status: "unsent" },
		]);
		expect(unsentTexts).toEqual(["B", "C", "D"]);
	});

	it("resubmits stored turns in order: A is sent, B, C and D queue behind it, each under its own id", async () => {
		let activeRun: AttachableAssistantRun | null = null;
		const { result, rerender } = renderHook(() =>
			useChatTurnAdmission({
				activeRun,
				isAiRequestPending: false,
				scopeKey: "chat-3",
			}),
		);
		let finishA!: () => void;
		const aStream = new Promise<void>((resolve) => {
			finishA = resolve;
		});
		const events: string[] = [];
		const onOptimisticMessage = vi.fn();
		const resubmit = (messageId: string) =>
			result.current.runTurnAdmission((admission) =>
				submitChatTurn({
					signal: new AbortController().signal,
					attachedFiles: [],
					buildRequestBody: async () => ({
						localCapabilitySession: null,
						model: "gpt-6-luna",
					}),
					chatId: "chat-3",
					currentRunAdmission:
						admission.status === "current_run"
							? {
									...admission,
									admitQueuedMessage: async ({ message }) => {
										events.push(`queued:${message.messageId}`);
										return {
											status: "queued",
											queuedMessage: {
												...queuedMessage,
												messageId: message.messageId,
											},
										};
									},
								}
							: admission,
					activeRun: null,
					editingMessageId: null,
					enqueueQueuedMessage: vi.fn(),
					enqueueStoppedFollowUp: vi.fn(),
					keepUnsentTurn: vi.fn(),
					messageId,
					onOptimisticMessage,
					onRequestPrepared: vi.fn(),
					sendMessage: (message) => {
						events.push(`sent:${message.messageId}`);
						return aStream;
					},
					text: messageId,
					workspaceId: attachedRunFixture.workspaceId,
				}),
			);

		const turns = ["A", "B", "C", "D"].map(resubmit);
		await waitFor(() => expect(events).toEqual(["sent:A"]));
		activeRun = attachedRunFixture;
		rerender();
		await expect(Promise.all(turns.slice(1))).resolves.toEqual([
			{ status: "queued" },
			{ status: "queued" },
			{ status: "queued" },
		]);
		finishA();
		await expect(turns[0]).resolves.toEqual({ status: "sent" });

		expect(events).toEqual(["sent:A", "queued:B", "queued:C", "queued:D"]);
		// Their messages are already shown; no second copy is added.
		expect(onOptimisticMessage).not.toHaveBeenCalled();
	});

	it("holds back later resubmissions when an earlier one fails before it is sent", async () => {
		const { result } = renderHook(() =>
			useChatTurnAdmission({
				activeRun: null,
				isAiRequestPending: false,
				scopeKey: "chat-4",
			}),
		);
		const holdBack = new AbortController();
		const sent: string[] = [];
		const failure = new Error("Token unavailable");
		const resubmit = (messageId: string) =>
			result.current.runTurnAdmission((admission) =>
				holdBackOnFailure(holdBack, () =>
					submitChatTurn({
						signal: AbortSignal.any([
							new AbortController().signal,
							holdBack.signal,
						]),
						attachedFiles: [],
						buildRequestBody: async () => {
							if (messageId === "A") throw failure;
							return { localCapabilitySession: null, model: "gpt-6-luna" };
						},
						chatId: "chat-4",
						currentRunAdmission:
							admission.status === "current_run"
								? {
										...admission,
										admitQueuedMessage: async () =>
											({ status: "no_active" }) as const,
									}
								: admission,
						activeRun: null,
						editingMessageId: null,
						enqueueQueuedMessage: vi.fn(),
						enqueueStoppedFollowUp: vi.fn(),
						keepUnsentTurn: vi.fn(),
						messageId,
						onOptimisticMessage: vi.fn(),
						onRequestPrepared: vi.fn(),
						sendMessage: (message) => {
							sent.push(message.messageId ?? "");
						},
						text: messageId,
						workspaceId: attachedRunFixture.workspaceId,
					}),
				),
			);

		const [a, b, c] = ["A", "B", "C"].map(resubmit);
		await expect(a).rejects.toBe(failure);
		// Released by A's failure, B and C see the hold before sending.
		await expect(Promise.all([b, c])).resolves.toEqual([
			{ status: "canceled" },
			{ status: "canceled" },
		]);
		expect(sent).toEqual([]);
	});

	it("leaves no pending send behind a turn that ended without sending", async () => {
		const { result } = renderHook(() =>
			useChatTurnAdmission({
				activeRun: null,
				isAiRequestPending: false,
				scopeKey: "chat-5",
			}),
		);
		// A held-back or canceled turn never dispatches.
		await expect(
			result.current.runTurnAdmission(async (admission) => admission.status),
		).resolves.toBe("direct");
		// So the next turn is sent directly, never queued into an unsaved chat.
		await expect(
			result.current.runTurnAdmission(async (admission) => admission.status),
		).resolves.toBe("direct");
	});

	it("does not queue against an unsaved chat after the SDK records a failed first send", async () => {
		let rejectSend!: (error: Error) => void;
		const transportResponse = new Promise<never>((_, reject) => {
			rejectSend = reject;
		});
		const chat = new Chat({
			transport: {
				sendMessages: () => transportResponse,
				reconnectToStream: async () => null,
			},
		});
		const { result } = renderHook(() =>
			useChatTurnAdmission({
				isAiRequestPending: false,
				activeRun: null,
				scopeKey: "unsaved-chat",
			}),
		);
		const first = result.current.runTurnAdmission(() =>
			sendChatMessage(chat, { text: "First message" }),
		);
		const followUp = result.current.runTurnAdmission(
			async (admission) => admission.status,
		);
		// The transport marks a send the server never accepted as rejected.
		const failure = new ChatSendUnconfirmedError("upstream_unreachable", null);
		const settled = first.catch(() => undefined);
		rejectSend(failure);
		await settled;
		expect(chat.error).toBe(failure);
		await expect(followUp).resolves.toBe("direct");
	});

	it("keeps a successful direct handoff queue-aware until the durable run attaches", async () => {
		let activeRun: AttachableAssistantRun | null = null;
		const { result, rerender } = renderHook(() =>
			useChatTurnAdmission({
				isAiRequestPending: false,
				activeRun,
				scopeKey: "chat-1",
			}),
		);

		await expect(result.current.runTurnAdmission(dispatch)).resolves.toBe(
			"direct",
		);

		await expect(result.current.runTurnAdmission(dispatch)).resolves.toBe(
			"current_run",
		);

		activeRun = attachedRunFixture;
		rerender();
		await act(() => Promise.resolve());
		activeRun = null;
		rerender();
		await act(() => Promise.resolve());

		await expect(
			result.current.runTurnAdmission(async (admission) => admission.status),
		).resolves.toBe("direct");
	});

	it("keeps a server-approved direct fallback queue-aware", async () => {
		const { result } = renderHook(() =>
			useChatTurnAdmission({
				isAiRequestPending: false,
				activeRun: null,
				scopeKey: "chat-1",
			}),
		);

		await result.current.runTurnAdmission(dispatch);
		await result.current.runTurnAdmission(async (admission) => {
			expect(admission.status).toBe("current_run");
			if (admission.status === "current_run") {
				admission.beginDirectSubmission();
			}
		});

		await expect(
			result.current.runTurnAdmission(async (admission) => admission.status),
		).resolves.toBe("current_run");
	});

	it("holds concurrent B and C behind A until A owns a durable run", async () => {
		let activeRun: AttachableAssistantRun | null = null;
		const { result, rerender } = renderHook(() =>
			useChatTurnAdmission({
				isAiRequestPending: false,
				activeRun,
				scopeKey: "chat-1",
			}),
		);
		let finishFirst!: () => void;
		const firstResponse = new Promise<void>((resolve) => {
			finishFirst = resolve;
		});
		let finishSecond!: () => void;
		const secondAdmission = new Promise<void>((resolve) => {
			finishSecond = resolve;
		});
		const admitted: string[] = [];

		const firstTurn = result.current.runTurnAdmission(async (admission) => {
			admitted.push(`A:${markSent(admission)}`);
			await firstResponse;
			return "A";
		});
		const secondTurn = result.current.runTurnAdmission(async (admission) => {
			admitted.push(`B:${admission.status}`);
			await secondAdmission;
			if (admission.status === "current_run") {
				admission.completeQueuedAdmission();
			}
			return "B";
		});
		const thirdTurn = result.current.runTurnAdmission(async (admission) => {
			admitted.push(`C:${admission.status}`);
			return "C";
		});

		await Promise.resolve();
		expect(admitted).toEqual(["A:direct"]);

		activeRun = attachedRunFixture;
		rerender();
		await act(() => Promise.resolve());
		expect(admitted).toEqual(["A:direct", "B:current_run"]);

		finishSecond();
		await secondTurn;
		await expect(thirdTurn).resolves.toBe("C");
		expect(admitted).toEqual(["A:direct", "B:current_run", "C:current_run"]);

		finishFirst();

		await expect(
			Promise.all([firstTurn, secondTurn, thirdTurn]),
		).resolves.toEqual(["A", "B", "C"]);
	});

	it("releases B and C in FIFO order when A setup fails", async () => {
		let activeRun: AttachableAssistantRun | null = null;
		const { result, rerender } = renderHook(() =>
			useChatTurnAdmission({
				isAiRequestPending: false,
				activeRun,
				scopeKey: "chat-1",
			}),
		);
		const setupError = new Error("A setup failed");
		const admitted: string[] = [];
		let finishSecond!: () => void;
		const secondStream = new Promise<void>((resolve) => {
			finishSecond = resolve;
		});

		const firstTurn = result.current.runTurnAdmission(async (admission) => {
			admitted.push(`A:${admission.status}`);
			throw setupError;
		});
		const secondTurn = result.current.runTurnAdmission(async (admission) => {
			admitted.push(`B:${markSent(admission)}`);
			await secondStream;
			return "B";
		});
		const thirdTurn = result.current.runTurnAdmission(async (admission) => {
			admitted.push(`C:${admission.status}`);
			return "C";
		});

		await expect(firstTurn).rejects.toBe(setupError);
		await waitFor(() => {
			expect(admitted).toEqual(["A:direct", "B:direct"]);
		});

		activeRun = attachedRunFixture;
		rerender();

		await expect(thirdTurn).resolves.toBe("C");
		finishSecond();
		await expect(Promise.all([secondTurn, thirdTurn])).resolves.toEqual([
			"B",
			"C",
		]);
		expect(admitted).toEqual(["A:direct", "B:direct", "C:current_run"]);
	});

	it("lets C queue after B starts a replacement run without waiting for B to finish", async () => {
		let activeRun: AttachableAssistantRun | null = null;
		let isAiRequestPending = true;
		const { result, rerender } = renderHook(() =>
			useChatTurnAdmission({
				isAiRequestPending,
				activeRun,
				scopeKey: "chat-1",
			}),
		);
		let finishB!: () => void;
		const bStream = new Promise<void>((resolve) => {
			finishB = resolve;
		});
		const admitQueuedMessage = vi
			.fn()
			.mockResolvedValueOnce({ status: "no_active" });
		const enqueueQueuedMessage = vi.fn(async () => queuedMessage);
		const preparedTexts: string[] = [];
		const sentTexts: string[] = [];
		const submit = (text: string, admission: ChatTurnAdmission) =>
			submitChatTurn({
				signal: new AbortController().signal,
				attachedFiles: [],
				buildRequestBody: async () => ({
					localCapabilitySession: null,
					model: "gpt-6-luna",
				}),
				chatId: "chat-1",
				currentRunAdmission:
					admission.status === "current_run"
						? { ...admission, admitQueuedMessage }
						: admission,
				editingMessageId: null,
				enqueueQueuedMessage,
				enqueueStoppedFollowUp: vi.fn(),
				keepUnsentTurn: vi.fn(),
				onOptimisticMessage: vi.fn(),
				onRequestPrepared: () => {
					preparedTexts.push(text);
				},
				onQueuedMessageSaved: vi.fn(),
				activeRun,
				sendMessage: ({ text: sentText }) => {
					sentTexts.push(sentText);
					return bStream;
				},
				text,
				workspaceId: attachedRunFixture.workspaceId,
			});

		const secondTurn = result.current.runTurnAdmission((admission) =>
			submit("B", admission),
		);
		const thirdTurn = result.current.runTurnAdmission((admission) =>
			submit("C", admission),
		);

		await waitFor(() => {
			expect(admitQueuedMessage).toHaveBeenCalledTimes(1);
			expect(sentTexts).toEqual(["B"]);
		});
		expect(preparedTexts).toEqual(["B"]);

		activeRun = attachedRunFixture;
		isAiRequestPending = true;
		rerender();

		await expect(thirdTurn).resolves.toEqual({ status: "queued" });
		expect(preparedTexts).toEqual(["B", "C"]);
		expect(admitQueuedMessage).toHaveBeenCalledOnce();
		expect(enqueueQueuedMessage).toHaveBeenCalledOnce();

		let bFinished = false;
		void secondTurn.then(() => {
			bFinished = true;
		});
		await Promise.resolve();
		expect(bFinished).toBe(false);

		finishB();
		await expect(secondTurn).resolves.toEqual({ status: "sent" });
	});

	it("promotes B to direct after A fails so B can keep its attachment", async () => {
		let isAiRequestPending = false;
		const { result, rerender } = renderHook(() =>
			useChatTurnAdmission({
				isAiRequestPending,
				scopeKey: "chat-1",
			}),
		);
		const setupError = new Error("A setup failed");
		let rejectFirst!: (error: Error) => void;
		const firstSetup = new Promise<never>((_resolve, reject) => {
			rejectFirst = reject;
		});
		const firstTurn = result.current.runTurnAdmission(async () => firstSetup);
		void firstTurn.catch(() => undefined);
		await act(() => Promise.resolve());
		isAiRequestPending = true;
		rerender();
		const sendMessage = vi.fn(async () => undefined);
		const secondTurn = result.current.runTurnAdmission((admission) =>
			submitChatTurn({
				signal: new AbortController().signal,
				attachedFiles: [
					{
						filename: "b.txt",
						id: "attachment-b",
						mediaType: "text/plain",
						type: "file",
						uploadStatus: "ready",
						url: "convex://b",
					},
				],
				buildRequestBody: async () => ({
					localCapabilitySession: null,
					model: "gpt-6-luna",
				}),
				chatId: "chat-1",
				currentRunAdmission:
					admission.status === "current_run"
						? {
								...admission,
								admitQueuedMessage: vi.fn(),
							}
						: admission,
				editingMessageId: null,
				enqueueQueuedMessage: vi.fn(),
				enqueueStoppedFollowUp: vi.fn(),
				keepUnsentTurn: vi.fn(),
				onOptimisticMessage: vi.fn(),
				onRequestPrepared: vi.fn(),
				sendMessage,
				text: "B",
				workspaceId: attachedRunFixture.workspaceId,
			}),
		);

		rejectFirst(setupError);
		await expect(firstTurn).rejects.toBe(setupError);
		await expect(secondTurn).resolves.toEqual({ status: "sent" });
		expect(sendMessage).toHaveBeenCalledWith(
			expect.objectContaining({
				files: [expect.objectContaining({ filename: "b.txt" })],
				text: "B",
			}),
			expect.anything(),
		);
	});

	it("cancels the old admission chain when the chat scope changes", async () => {
		let scopeKey = "chat-1";
		const { result, rerender } = renderHook(() =>
			useChatTurnAdmission({
				isAiRequestPending: false,
				scopeKey,
			}),
		);
		let finishFirst!: () => void;
		const firstResponse = new Promise<void>((resolve) => {
			finishFirst = resolve;
		});
		const oldAdmissions: string[] = [];

		const firstTurn = result.current.runTurnAdmission(
			async () => firstResponse,
		);
		const oldSecondTurn = result.current.runTurnAdmission(async (admission) => {
			oldAdmissions.push(admission.status);
			return admission.status;
		});

		scopeKey = "chat-2";
		rerender();
		const newTurn = result.current.runTurnAdmission(
			async (admission) => admission.status,
		);

		await expect(newTurn).resolves.toBe("direct");
		await expect(oldSecondTurn).resolves.toBe("canceled");
		expect(oldAdmissions).toEqual(["canceled"]);

		finishFirst();
		await firstTurn;
	});

	it("cancels an unaccepted queued operation when the session unmounts", async () => {
		const { result, unmount } = renderHook(() =>
			useChatTurnAdmission({
				isAiRequestPending: false,
				scopeKey: "chat-1",
			}),
		);
		let finishFirst!: () => void;
		const firstResponse = new Promise<void>((resolve) => {
			finishFirst = resolve;
		});
		const firstTurn = result.current.runTurnAdmission(
			async () => firstResponse,
		);
		const secondTurn = result.current.runTurnAdmission(
			async (admission) => admission.status,
		);

		unmount();

		await expect(secondTurn).resolves.toBe("canceled");
		finishFirst();
		await firstTurn;
	});
});
