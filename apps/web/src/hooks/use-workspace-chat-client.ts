import { Chat } from "@ai-sdk/react";
import { isLocalFolderToolContinuationMessage } from "@workspace/ai/local-folder-tool-contract";
import type { ChatAddToolOutputFunction, UIMessage } from "ai";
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
import { createDesktopLocalToolCallHandler } from "@/lib/desktop-local-tool-call";
import type { QueuedChatAcceptance } from "@/lib/queued-chat-session";
import { shouldAutomaticallyContinueRendererChat } from "@/lib/renderer-chat-session";
import type { ChatStreamReconnectProgress } from "@/lib/resumable-chat-transport";
import { api } from "../../../../convex/_generated/api";
import type { Id } from "../../../../convex/_generated/dataModel";
import { useLocalFileStorage } from "./use-local-file-storage";
import { useWorkspaceChatTransport } from "./use-workspace-chat-transport";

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
								(requestBody?.continueRunId &&
									!requestBody.steerQueuedMessageId) ||
								!isLocalFolderToolContinuationMessage(request.messages.at(-1))
							) {
								if (requestBody) latestRequestBody = requestBody;
								return transport.sendMessages(request);
							}
							const body = latestRequestBody;
							if (!body?.continueRunId)
								throw new Error(
									"Local tool output is missing its continuation run.",
								);
							return transport.sendMessages({ ...request, body });
						},
						() => acceptedRuns.read(request.abortSignal),
					),
				reconnectToStream: (request) => {
					requests.beginRequest();
					return transport.reconnectToStream(request);
				},
				resumeStreamIsReplay: transport.resumeStreamIsReplay,
			},
			sendAutomaticallyWhen: shouldAutomaticallyContinueRendererChat,
			onToolCall: createDesktopLocalToolCallHandler({
				addToolOutputRef,
				fetchImpl: fetch,
				fileStorage,
				resolveRequestBody: async () => {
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
						run?.status !== "running" ||
						run.assistantMessageId !== chat.messages.at(-1)?.id ||
						run.localCapabilitySession?.id !== body.localCapabilitySession?.id
					)
						throw new Error(
							"Local tool continuation no longer belongs to the active generation.",
						);
					const {
						replayQueuedMessageId,
						replayQueuedMessageOrigin,
						replayQueuedMessageStatus,
						steerQueuedMessageId,
						...continuationBody
					} = body;
					const context = { ...continuationBody, continueRunId: run._id };
					latestRequestBody = context;
					return context;
				},
			}),
		});
		// A request retains its own output callback even after its view unmounts.
		addToolOutputRef.current = chat.addToolOutput;
		const sendMessage = (...args: Parameters<typeof chat.sendMessage>) =>
			sendChatMessage(chat, ...args);
		const sendQueuedMessage = (...args: Parameters<typeof chat.sendMessage>) =>
			sendQueuedChatMessage(chat, ...args);
		const resendMessage = (
			message: UIMessage,
			...args: Parameters<typeof chat.sendMessage>
		) => resendChatMessage(chat, message, ...args);
		return {
			// Returns a stop for the current request only; a newer send or
			// reconnect makes it a no-op.
			captureLocalStop: () => requests.captureLocalStop(() => chat.stop()),
			chat,
			resendMessage,
			sendMessage,
			sendQueuedMessage,
			// Stops `activeRunId` and the runs of sends dispatched before this call.
			stopRequests: requests.stopRequests,
			fileStorage,
		};
	}, [acceptedRuns, chatId, convex, fileStorage, transport, workspaceId]);
	return {
		...client,
		reconnectProgress: reconnectingChats.get(chatId) ?? null,
	};
};
