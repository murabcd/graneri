import { Chat } from "@ai-sdk/react";
import type { HostedHumanDecisionResponse } from "@workspace/ai/hosted-human-decision";
import {
	isLocalFolderToolContinuationMessage,
	isLocalFolderToolName,
} from "@workspace/ai/local-folder-tool-contract";
import {
	type ChatAddToolOutputFunction,
	getToolName,
	isToolUIPart,
	lastAssistantMessageIsCompleteWithApprovalResponses,
	type UIMessage,
	type UIMessageChunk,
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
import { awaitsLocalToolCall } from "@/lib/local-capability-run-state";
import { logError } from "@/lib/logger";
import type { QueuedChatSendMessage } from "@/lib/queued-chat-intent";
import type { QueuedChatAcceptance } from "@/lib/queued-chat-session";
import { shouldAutomaticallyContinueRendererChat } from "@/lib/renderer-chat-session";
import type { ChatStreamReconnectProgress } from "@/lib/resumable-chat-transport";
import { api } from "../../../../convex/_generated/api";
import type { Id } from "../../../../convex/_generated/dataModel";
import { useLocalFileStorage } from "./use-local-file-storage";
import { useWorkspaceChatTransport } from "./use-workspace-chat-transport";

// Desktop-local calls an assistant message already resolved; server tools in
// the same message are not this renderer's to continue.
const getCompletedLocalToolCallIds = (message: UIMessage | undefined) =>
	(message?.parts ?? []).flatMap((part) =>
		isToolUIPart(part) &&
		isLocalFolderToolName(getToolName(part)) &&
		(part.state === "output-available" || part.state === "output-error")
			? [part.toolCallId]
			: [],
	);

// Every request this chat sends that can fail, so Retry repeats the failed
// request itself rather than an older one. Submissions are owned durably by
// the unconfirmed submission store; recording them only supersedes the rest.
export type ChatTurnRequest =
	| { kind: "submit" }
	| { kind: "regenerate"; assistantMessageId: string }
	| { kind: "resend" }
	| { kind: "human_decision"; response: HostedHumanDecisionResponse }
	| { kind: "local_tool_continuation"; runId: Id<"assistantRuns"> };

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

type LocalToolContinuation = ChatRequestContext & { continueRunId: string };

// The body that continues `continueRunId` from a send's chat context.
const localToolContinuationBody = (
	body: ChatRequestContext,
	continueRunId: string,
): LocalToolContinuation => ({ ...continuationBody(body), continueRunId });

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
		// The context of the latest send, the base of a local tool continuation.
		let latestRequestContext: ChatRequestContext | null = null;
		// The body an automatic local tool continuation is sent with, and the run
		// it continues. Only a local tool resolution sets it, so a send that
		// starts or steers a turn while a tool executes cannot retarget it.
		let localToolContinuation: LocalToolContinuation | null = null;
		// The latest request of this chat, scoped with the chat itself.
		let lastRequest: ChatTurnRequest | null = null;
		const recordRequest = (request: ChatTurnRequest) => {
			lastRequest = request;
		};
		const addToolOutputRef: {
			current: ChatAddToolOutputFunction<UIMessage> | null;
		} = { current: null };
		const localToolCalls =
			createLocalToolCallClaims<
				Parameters<ChatAddToolOutputFunction<UIMessage>>[0]
			>();
		// A new send or a stop makes recovery work started before it stale.
		let recoveryEpoch = 0;
		// A reconnect is a request the SDK does not report as busy until its
		// stream attaches. No automatic continuation starts while one is in
		// flight; the outputs it deferred are checked again once it ends.
		let activeResumes = 0;
		// Deferred outputs, by the recovery epoch they were deferred in: a send or
		// Stop since then means the old resume must not restart that work.
		const deferredToolCallIds = new Map<string, number>();
		// Applies a tool output to the chat without awaiting it: the caller may
		// run inside the SDK's message job, which this output joins.
		const applyOutput = (
			submission: Parameters<ChatAddToolOutputFunction<UIMessage>>[0],
		) => {
			void Promise.resolve(chat.addToolOutput(submission)).catch(
				(error: unknown) => {
					logError({
						event: "client.error",
						error,
						message: "Failed to apply a desktop-local tool output",
					});
				},
			);
		};
		const endResume = () => {
			activeResumes -= 1;
			if (activeResumes > 0) return;
			const deferred = [...deferredToolCallIds];
			deferredToolCallIds.clear();
			for (const [toolCallId, epoch] of deferred) {
				const part = chat.lastMessage?.parts.find(
					(candidate) =>
						isToolUIPart(candidate) && candidate.toolCallId === toolCallId,
				);
				if (epoch !== recoveryEpoch || !part || !isToolUIPart(part)) continue;
				// Applying the output again runs the automatic check with no
				// request in flight.
				const submission =
					part.state === "output-error"
						? {
								errorText: part.errorText,
								state: "output-error" as const,
								tool: getToolName(part),
								toolCallId,
							}
						: part.state === "output-available"
							? { output: part.output, tool: getToolName(part), toolCallId }
							: null;
				if (submission) applyOutput(submission);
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
									latestRequestContext = continuationBody(requestBody);
								return transport.sendMessages(request);
							}
							const body = requestBody?.continueRunId
								? requestBody
								: localToolContinuation;
							if (!body?.continueRunId)
								throw new Error(
									"Assistant output is missing its continuation run.",
								);
							const continuation = continuationBody(body);
							latestRequestContext = continuation;
							// A failed continuation keeps its outputs handed off: it stays
							// the chat's error until an explicit Retry, never a retry loop.
							return transport.sendMessages({
								...request,
								body: continuation,
							});
						},
						() => acceptedRuns.read(request.abortSignal),
					),
				reconnectToStream: async (request) => {
					requests.beginRequest();
					activeResumes += 1;
					let ended = false;
					const end = () => {
						if (ended) return;
						ended = true;
						endResume();
					};
					try {
						const stream = await transport.reconnectToStream(request);
						if (!stream) {
							end();
							return null;
						}
						const reader = stream.getReader();
						return new ReadableStream<UIMessageChunk>({
							async pull(controller) {
								try {
									const result = await reader.read();
									if (result.done) {
										end();
										controller.close();
										return;
									}
									controller.enqueue(result.value);
								} catch (error) {
									end();
									controller.error(error);
								}
							},
							cancel(reason) {
								end();
								return reader.cancel(reason);
							},
						});
					} catch (error) {
						end();
						throw error;
					}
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
					// A send or Stop during this check's awaits makes its outcome stale.
					const epoch = recoveryEpoch;
					// A replayed stream brings back outputs already continued.
					const completedToolCallIds = getCompletedLocalToolCallIds(
						state.messages.at(-1),
					);
					if (completedToolCallIds.every(localToolCalls.isHandedOff))
						return false;
					const run = await convex.query(api.assistantRuns.getAttachableRun, {
						workspaceId,
						chatId,
					});
					if (
						!run ||
						run._id !== localToolContinuation?.continueRunId ||
						!state.messages.at(-1)?.parts.some(
							(part) =>
								isToolUIPart(part) &&
								awaitsLocalToolCall(run, {
									toolCallId: part.toolCallId,
									toolName: getToolName(part),
								}),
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
					if (!aligned) {
						localToolCalls.releaseUnreserved(completedToolCallIds);
						return false;
					}
					if (epoch !== recoveryEpoch) return false;
					if (activeResumes > 0) {
						for (const toolCallId of completedToolCallIds)
							deferredToolCallIds.set(toolCallId, epoch);
						return false;
					}
					// Concurrent automatic checks can each pass their awaits; the first
					// to finish reserves these outputs for its continuation request.
					if (completedToolCallIds.every(localToolCalls.isHandedOff))
						return false;
					for (const toolCallId of completedToolCallIds)
						localToolCalls.handOff(toolCallId);
					recordRequest({ kind: "local_tool_continuation", runId: run._id });
					return true;
				}
				return true;
			},
			onToolCall: createDesktopLocalToolCallHandler({
				addToolOutputRef,
				fetchImpl: fetch,
				fileStorage,
				resolveRequestBody: async (toolCall) => {
					let claim = localToolCalls.claimLive(toolCall.toolCallId);
					if (!claim.owned) {
						// A resumed stream replays a call this renderer resolves; the
						// replayed message takes that resolution's output.
						const output = await claim.output;
						if (output) {
							applyOutput(output);
							return null;
						}
						// The earlier resolution gave the call up, so this one takes it.
						claim = localToolCalls.claimLive(toolCall.toolCallId);
						if (!claim.owned) return null;
					}
					try {
						const body = latestRequestContext;
						if (!body || !workspaceId)
							throw new Error(
								"Local tool continuation is missing its chat context.",
							);
						const run = await convex.query(api.assistantRuns.getAttachableRun, {
							workspaceId,
							chatId,
						});
						if (
							!run ||
							!awaitsLocalToolCall(run, toolCall) ||
							run.localCapabilitySession?.id !== body.localCapabilitySession?.id
						)
							throw new Error(
								"Local tool continuation no longer belongs to the active generation.",
							);
						localToolContinuation = localToolContinuationBody(body, run._id);
						return localToolContinuation;
					} catch (error) {
						localToolCalls.release(toolCall.toolCallId);
						throw error;
					}
				},
			}),
		});
		// A request retains its own output callback even after its view unmounts.
		const addToolOutput: ChatAddToolOutputFunction<UIMessage> = (
			submission,
		) => {
			const body: ChatRequestContext | undefined = submission.options?.body;
			if (body) latestRequestContext = continuationBody(body);
			if (body?.continueRunId)
				localToolContinuation = localToolContinuationBody(
					body,
					body.continueRunId,
				);
			localToolCalls.recordOutput(submission.toolCallId, submission);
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
				submitToolOutput: async (submission, isOwned) => {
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
							awaitsLocalToolCall(current, {
								toolCallId: submission.toolCallId,
								toolName: submission.tool,
							})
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
					if (!seeded || epoch !== recoveryEpoch || !isOwned()) return false;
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
			readLastRequest: () => lastRequest,
			recordRequest,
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
