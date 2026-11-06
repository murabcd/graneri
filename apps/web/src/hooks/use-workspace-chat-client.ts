import { Chat } from "@ai-sdk/react";
import { isLocalFolderToolContinuationMessage } from "@workspace/ai/local-folder-tool-contract";
import {
	type ChatAddToolOutputFunction,
	getToolName,
	isToolUIPart,
	lastAssistantMessageIsCompleteWithApprovalResponses,
	type UIMessage,
} from "ai";
import { useConvex } from "convex/react";
import * as React from "react";
import { stopChatRun } from "@/lib/chat-active-stream";
import { createChatRequestCoordinator } from "@/lib/chat-request-coordinator";
import type { ChatRequestContext } from "@/lib/chat-request-preparation";
import {
	resendChatMessage,
	sendChatMessage,
	sendQueuedChatMessage,
} from "@/lib/chat-send";
import {
	createDesktopLocalToolCallHandler,
	executeDesktopLocalToolCall,
} from "@/lib/desktop-local-tool-call";
import {
	alignLocalCapabilityContinuation,
	seedLocalCapabilityContinuation,
} from "@/lib/local-capability-continuation";
import {
	createLocalToolCallClaims,
	type RecoverableLocalCapabilityRun,
	recoverPendingLocalCapabilityToolCalls,
} from "@/lib/local-capability-run-recovery";
import type { QueuedChatSendMessage } from "@/lib/queued-chat-intent";
import type { QueuedChatAcceptance } from "@/lib/queued-chat-session";
import { shouldAutomaticallyContinueRendererChat } from "@/lib/renderer-chat-session";
import type { ChatStreamReconnectProgress } from "@/lib/resumable-chat-transport";
import { api } from "../../../../convex/_generated/api";
import type { Id } from "../../../../convex/_generated/dataModel";
import { useLocalFileStorage } from "./use-local-file-storage";
import { useWorkspaceChatTransport } from "./use-workspace-chat-transport";

// Queue ids identify a single user submission, never an assistant continuation.
const continuationBody = (body: ChatRequestContext): ChatRequestContext => {
	const {
		replayQueuedMessageId,
		replayQueuedMessageOrigin,
		replayQueuedMessageStatus,
		steerQueuedMessageId,
		...context
	} = body;
	return context;
};

export const useWorkspaceChatClient = ({
	chatId,
	workspaceId,
	onQueuedAcceptance,
}: {
	chatId: string;
	workspaceId: Id<"workspaces"> | null;
	onQueuedAcceptance?: (acceptance: QueuedChatAcceptance) => void;
}) => {
	const convex = useConvex();
	const fileStorage = useLocalFileStorage({ chatId, workspaceId });
	// The transport is shared per workspace, so progress is kept per chat.
	const [reconnectingChats, setReconnectingChats] = React.useState(
		() => new Map<string, ChatStreamReconnectProgress>(),
	);
	const onReconnectChange = React.useCallback(
		(id: string, progress: ChatStreamReconnectProgress | null) => {
			setReconnectingChats((current) => {
				if (!progress && !current.has(id)) return current;
				const next = new Map(current);
				if (progress) next.set(id, progress);
				else next.delete(id);
				return next;
			});
		},
		[],
	);
	// The run each accepted request started, keyed by the request's own signal.
	const [acceptedRuns] = React.useState(() => {
		const runIds = new WeakMap<AbortSignal, Id<"assistantRuns">>();
		return {
			read: (signal: AbortSignal | undefined) =>
				(signal && runIds.get(signal)) ?? null,
			record: (signal: AbortSignal, runId: Id<"assistantRuns">) => {
				runIds.set(signal, runId);
			},
		};
	});
	const transport = useWorkspaceChatTransport(
		workspaceId,
		onQueuedAcceptance,
		onReconnectChange,
		acceptedRuns.record,
	);
	const client = React.useMemo(() => {
		// The body of the latest send. An automatic local tool continuation
		// carries none, so it continues from this one.
		let latestRequestBody: ChatRequestContext | null = null;
		const addToolOutputRef: {
			current: ChatAddToolOutputFunction<UIMessage> | null;
		} = { current: null };
		const localToolCalls = createLocalToolCallClaims();
		// A new send or a stop makes recovery work started before it stale.
		let recoveryEpoch = 0;
		const releaseLocalToolCalls = (
			runId: string,
			message: UIMessage | undefined,
		) => {
			for (const part of message?.parts ?? []) {
				if (isToolUIPart(part)) localToolCalls.release(runId, part.toolCallId);
			}
		};
		const requests = createChatRequestCoordinator({
			stopRun: async (runId) => {
				if (!workspaceId) {
					throw new Error("Cannot stop a chat run without a workspace.");
				}
				await stopChatRun({ chatId, runId, workspaceId });
			},
		});
		const chat: Chat<UIMessage> = new Chat({
			id: chatId,
			transport: {
				sendMessages: (request) =>
					requests.trackSend(
						() => {
							const requestBody: ChatRequestContext | undefined = request.body;
							if (
								request.trigger === "regenerate-message" ||
								request.messages.at(-1)?.role !== "assistant"
							) {
								recoveryEpoch += 1;
								if (requestBody)
									latestRequestBody = continuationBody(requestBody);
								return transport.sendMessages(request);
							}
							const body = requestBody?.continueRunId
								? requestBody
								: latestRequestBody;
							if (!body?.continueRunId)
								throw new Error(
									"Assistant output is missing its continuation run.",
								);
							const runId = body.continueRunId;
							latestRequestBody = continuationBody(body);
							// A continuation that never reached the run leaves its local
							// calls pending, so recovery may resolve them again.
							return transport
								.sendMessages({ ...request, body: latestRequestBody })
								.catch((error: unknown) => {
									releaseLocalToolCalls(runId, request.messages.at(-1));
									throw error;
								});
						},
						() => acceptedRuns.read(request.abortSignal),
					),
				reconnectToStream: (request) => {
					requests.beginRequest();
					return transport.reconnectToStream(request);
				},
				resumeStreamIsReplay: transport.resumeStreamIsReplay,
			},
			sendAutomaticallyWhen: async (state) => {
				if (!shouldAutomaticallyContinueRendererChat(state)) return false;
				if (lastAssistantMessageIsCompleteWithApprovalResponses(state))
					return true;
				if (
					workspaceId &&
					isLocalFolderToolContinuationMessage(state.messages.at(-1))
				) {
					const run = await convex.query(api.assistantRuns.getAttachableRun, {
						workspaceId,
						chatId,
					});
					if (
						run?.status !== "running" ||
						run._id !== latestRequestBody?.continueRunId ||
						!run.pendingLocalCapabilityToolCalls.some((pending) =>
							state.messages
								.at(-1)
								?.parts.some(
									(part) =>
										isToolUIPart(part) &&
										part.toolCallId === pending.toolCallId &&
										getToolName(part) === pending.toolName,
								),
						)
					)
						return false;
					const aligned =
						chat.messages === state.messages &&
						(await alignLocalCapabilityContinuation({
							assistantMessageId: run.assistantMessageId,
							chat,
							loadMessages: () =>
								convex.query(api.chats.getMessagesSnapshot, {
									workspaceId,
									chatId,
								}),
						}));
					// Newer chat state superseded this output; recovery resolves it.
					if (!aligned) releaseLocalToolCalls(run._id, state.messages.at(-1));
					return aligned;
				}
				return true;
			},
			onToolCall: createDesktopLocalToolCallHandler({
				addToolOutputRef,
				fetchImpl: fetch,
				fileStorage,
				resolveRequestBody: async (toolCall) => {
					const body = latestRequestBody;
					if (!body || !workspaceId)
						throw new Error(
							"Local tool continuation is missing its chat context.",
						);
					const run = await convex.query(api.assistantRuns.getAttachableRun, {
						workspaceId,
						chatId,
					});
					if (
						(run?.status !== "running" && run?.status !== "waiting_for_user") ||
						!run.pendingLocalCapabilityToolCalls.some(
							(pending) =>
								pending.toolCallId === toolCall.toolCallId &&
								pending.toolName === toolCall.toolName,
						) ||
						run.localCapabilitySession?.id !== body.localCapabilitySession?.id
					)
						throw new Error(
							"Local tool continuation no longer belongs to the active generation.",
						);
					localToolCalls.takeOver(run._id, toolCall.toolCallId);
					const context = { ...continuationBody(body), continueRunId: run._id };
					latestRequestBody = context;
					return context;
				},
			}),
		});
		// A request retains its own output callback even after its view unmounts.
		const addToolOutput: ChatAddToolOutputFunction<UIMessage> = (
			submission,
		) => {
			const body: ChatRequestContext | undefined = submission.options?.body;
			if (body) latestRequestBody = continuationBody(body);
			return chat.addToolOutput(submission);
		};
		addToolOutputRef.current = addToolOutput;
		// Resolves pending desktop-local calls nobody in this renderer resolves,
		// such as after a reload, and continues their run with the output.
		const recoverLocalToolCalls = async ({
			buildRequestBody,
			onExecutionError,
			run,
		}: Pick<
			Parameters<typeof recoverPendingLocalCapabilityToolCalls>[0],
			"buildRequestBody" | "onExecutionError"
		> & { run: RecoverableLocalCapabilityRun | null }) => {
			if (!workspaceId || !run) return;
			const epoch = recoveryEpoch;
			await recoverPendingLocalCapabilityToolCalls({
				buildRequestBody,
				claims: localToolCalls,
				executeToolCall: ({ localCapabilitySession, toolCall }) =>
					executeDesktopLocalToolCall({
						fetchImpl: fetch,
						fileStorage,
						localCapabilitySession,
						toolCall,
					}),
				onExecutionError,
				run,
				submitToolOutput: async (submission) => {
					// The run still waits on this exact call, and no send or Stop
					// in this renderer has superseded the recovery.
					const readCurrentRun = async () => {
						if (epoch !== recoveryEpoch) return null;
						const current = await convex.query(
							api.assistantRuns.getAttachableRun,
							{ workspaceId, chatId },
						);
						return epoch === recoveryEpoch &&
							current?._id === run._id &&
							current.pendingLocalCapabilityToolCalls.some(
								(pending) => pending.toolCallId === submission.toolCallId,
							)
							? current
							: null;
					};
					const current = await readCurrentRun();
					if (!current) return false;
					const seeded = await seedLocalCapabilityContinuation({
						assistantMessageId: current.assistantMessageId,
						chat,
						isCurrent: async () =>
							(await readCurrentRun())?.assistantMessageId ===
							current.assistantMessageId,
						loadMessages: () =>
							convex.query(api.chats.getMessagesSnapshot, {
								workspaceId,
								chatId,
							}),
					});
					if (!seeded || epoch !== recoveryEpoch) return false;
					await addToolOutput(submission);
					return true;
				},
			});
		};
		const sendMessage = (...args: Parameters<typeof chat.sendMessage>) =>
			sendChatMessage(chat, ...args);
		const sendQueuedMessage: QueuedChatSendMessage = (...args) =>
			sendQueuedChatMessage(chat, ...args);
		const resendMessage = (
			message: UIMessage,
			...args: Parameters<typeof chat.sendMessage>
		) => resendChatMessage(chat, message, ...args);
		return {
			// Returns a stop for the current request only; a newer send or
			// reconnect makes it a no-op.
			captureLocalStop: () =>
				requests.captureLocalStop(() => {
					recoveryEpoch += 1;
					void chat.stop();
				}),
			chat,
			addToolOutput,
			resendMessage,
			sendMessage,
			sendQueuedMessage,
			// Stops `activeRunId` and the runs of sends dispatched before this call.
			stopRequests: (
				activeRunId: Parameters<typeof requests.stopRequests>[0],
			) => {
				recoveryEpoch += 1;
				return requests.stopRequests(activeRunId);
			},
			recoverLocalToolCalls,
			fileStorage,
		};
	}, [acceptedRuns, chatId, convex, fileStorage, transport, workspaceId]);
	return {
		...client,
		reconnectProgress: reconnectingChats.get(chatId) ?? null,
	};
};
