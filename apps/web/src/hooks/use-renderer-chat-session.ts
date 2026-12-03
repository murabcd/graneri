import { useChat } from "@ai-sdk/react";
import type { HostedHumanDecisionResponse } from "@workspace/ai/hosted-human-decision";
import { HOSTED_REQUEST_USER_INPUT_TOOL_NAME } from "@workspace/ai/hosted-user-question";
import type { LocalCapabilitySession } from "@workspace/ai/local-capability-session";
import type { UIMessage } from "ai";
import { useMutation } from "convex/react";
import * as React from "react";
import { toast } from "sonner";
import {
	getReadyFileParts,
	restoreChatAttachments,
} from "@/components/ai-elements/file-attachment-utils";
import type { AttachableAssistantRunQueryResult } from "@/lib/attachable-assistant-run";
import { getChatErrorDisplayMessage } from "@/lib/chat-error-message";
import {
	normalizeChatMessages,
	removeChatMessageById,
} from "@/lib/chat-message-state";
import { toQueuedUserMessageInput } from "@/lib/chat-queue";
import type { QueuedFollowUpMessage } from "@/lib/chat-queued-followups";
import type { ChatRequestBody } from "@/lib/chat-request-preparation";
import { getUIMessageSeedKey } from "@/lib/chat-snapshot";
import {
	holdBackOnFailure,
	type SendChatTurn,
	submitChatTurn,
} from "@/lib/chat-submit-session";
import { applyPendingBranchReplacement } from "@/lib/chat-thread";
import { getCachedConvexToken } from "@/lib/convex-token";
import { logError } from "@/lib/logger";
import { prepareRendererHumanDecisionMessages } from "@/lib/renderer-chat-session";
import { api } from "../../../../convex/_generated/api";
import type { Id } from "../../../../convex/_generated/dataModel";
import { useChatHumanDecisionSubmission } from "./use-chat-human-decision-submission";
import { useChatInteractionSession } from "./use-chat-interaction-session";
import { useChatStop } from "./use-chat-stop";
import { useChatTurnAdmission } from "./use-chat-turn-admission";
import { useChatTurnFailure } from "./use-chat-turn-failure";
import { useQueuedChatSession } from "./use-queued-chat-session";
import { useQueuedFollowUps } from "./use-queued-follow-ups";
import { useRendererChatHistory } from "./use-renderer-chat-history";
import { useRendererChatPresentation } from "./use-renderer-chat-presentation";
import { useResumeActiveChatRun } from "./use-resume-active-chat-run";
import { useUnconfirmedChatSubmissionOwner } from "./use-unconfirmed-chat-submission-owner";
import { useWorkspaceChatClient } from "./use-workspace-chat-client";

type SubmitRendererChatTurnInput = Omit<
	Parameters<typeof submitChatTurn>[0],
	| "admitQueuedMessage"
	| "chatId"
	| "currentRunAdmission"
	| "activeRun"
	| "enqueueQueuedMessage"
	| "enqueueStoppedFollowUp"
	| "keepUnsentTurn"
	| "onOptimisticMessage"
	| "onQueuedMessageSaved"
	| "sendMessage"
	| "signal"
	| "workspaceId"
>;

type UpdateQueuedRendererChatTurnInput = Pick<
	SubmitRendererChatTurnInput,
	"buildRequestBody" | "metadata" | "text" | "attachedFiles"
> & {
	onRequestPrepared?: SubmitRendererChatTurnInput["onRequestPrepared"];
};

type RegenerateRendererChatTurnInput = {
	assistantMessageId: string;
};

const getAttachableActiveRun = (
	activeRun: AttachableAssistantRunQueryResult,
) => (!activeRun || activeRun.status === "stopping" ? null : activeRun);

const getActivePendingBranchMessageId = ({
	messageId,
	persistedMessages,
}: {
	messageId: string | null;
	persistedMessages: UIMessage[];
}) =>
	messageId && persistedMessages.some((message) => message.id === messageId)
		? messageId
		: null;

const isAiChatRequestPending = (status: string) =>
	status === "submitted" || status === "streaming";

export const useRendererChatSession = ({
	activeRun: persistedActiveRun,
	buildContinuationRequestBody,
	chatId,
	contextLabel,
	isExternallyBlocked = false,
	isStoredChat,
	localCapabilitySession,
	onEditQueuedMessage,
	stopExternalRun,
	workspaceId,
}: {
	activeRun: AttachableAssistantRunQueryResult;
	buildContinuationRequestBody: (
		localCapabilitySession: LocalCapabilitySession | null,
	) => Promise<ChatRequestBody>;
	chatId: string;
	contextLabel: string;
	isExternallyBlocked?: boolean;
	// Whether the chat is saved yet: only a saved chat has history to load
	// and a run to resume.
	isStoredChat: boolean;
	localCapabilitySession: LocalCapabilitySession | null;
	onEditQueuedMessage: (message: QueuedFollowUpMessage) => void;
	stopExternalRun?: () => Promise<boolean>;
	workspaceId: Id<"workspaces"> | null;
}) => {
	const buildCurrentRequestBody = React.useCallback(
		() => buildContinuationRequestBody(localCapabilitySession),
		[buildContinuationRequestBody, localCapabilitySession],
	);
	const activeRun = getAttachableActiveRun(persistedActiveRun);
	const branchFromMessage = useMutation(api.chatBranches.branchFromMessage);
	const enqueueQueuedMessage = useMutation(
		api.assistantQueuedMessages.enqueueForActiveRun,
	);
	const admitQueuedMessage = useMutation(
		api.assistantQueuedMessages.enqueueForCurrentRun,
	);
	const enqueueStoppedFollowUp = useMutation(
		api.assistantQueuedMessages.enqueueStoppedFollowUp,
	);
	const updateQueuedMessage = useMutation(
		api.assistantQueuedMessages.updateQueued,
	);
	const { session: queueSession, snapshot: queueSnapshot } =
		useQueuedChatSession({
			activeRunId: persistedActiveRun?._id ?? null,
			scopeKey: `${workspaceId}:${chatId}`,
		});
	const {
		chat,
		addToolOutput,
		resendMessage,
		sendMessage,
		sendQueuedMessage,
		reconnectProgress,
		captureLocalStop,
		readLastRequest,
		recordRequest,
		recoverLocalToolCalls,
		stopRequests,
	} = useWorkspaceChatClient({
		chatId,
		workspaceId,
		onQueuedAcceptance: queueSession.accept,
	});
	const {
		messages,
		setMessages,
		regenerate,
		error,
		status,
		resumeStream,
		addToolApprovalResponse,
		clearError,
	} = useChat({
		chat,
	});
	const {
		cancelPreparedRequests,
		commitOptimisticMessage,
		isPreparingRequest,
		localOptimisticMessages,
		latestSentMessageId,
		rollbackOptimisticMessage,
		runPreparedRequest,
		branchMessagesFrom,
	} = useChatInteractionSession({ chatId, setMessages });

	const controllerMessages = React.useMemo(
		() => normalizeChatMessages(messages),
		[messages],
	);
	const isAiRequestPending = isAiChatRequestPending(status);
	const {
		persistedMessages,
		isSyncingBodies: isPersistedMessagesSyncing,
		compactionActivity,
		hasEarlierMessages,
		isLoadingEarlierMessages,
		loadEarlierMessages,
	} = useRendererChatHistory({
		activeRun,
		chatId: isStoredChat ? chatId : null,
		controllerMessages,
		isStreaming: isAiRequestPending,
		workspaceId,
	});
	const [pendingBranchMessageId, setPendingBranchMessageId] = React.useState<
		string | null
	>(null);
	const activePendingBranchMessageId = getActivePendingBranchMessageId({
		messageId: pendingBranchMessageId,
		persistedMessages,
	});
	const sessionPersistedMessages = React.useMemo(
		() =>
			applyPendingBranchReplacement(
				persistedMessages,
				activePendingBranchMessageId,
			),
		[activePendingBranchMessageId, persistedMessages],
	);
	const isChatRequestPending = isAiRequestPending || isPreparingRequest;
	const unconfirmed = useUnconfirmedChatSubmissionOwner({
		chatId,
		persistedMessages: sessionPersistedMessages,
		resendMessage,
		rollbackOptimisticMessage,
		workspaceId,
	});
	// Sends in flight in this tab, plus stored unconfirmed sends not shown yet.
	const optimisticMessages = React.useMemo(() => {
		const shownIds = new Set(
			localOptimisticMessages.map((message) => message.id),
		);
		return [
			...localOptimisticMessages,
			...unconfirmed.messages.filter((message) => !shownIds.has(message.id)),
		];
	}, [localOptimisticMessages, unconfirmed.messages]);
	const {
		activeAssistantMessageId,
		displayMessages,
		pendingHumanDecision,
		runPlan,
		streamingMessageIds,
	} = useRendererChatPresentation({
		activeRun,
		controllerMessages,
		localOptimisticMessages: optimisticMessages,
		persistedMessages: sessionPersistedMessages,
		pendingQueuedMessages: queueSnapshot.pendingMessages,
	});
	React.useEffect(() => {
		queueSession.reconcilePersistedMessages(sessionPersistedMessages);
	}, [queueSession, sessionPersistedMessages]);
	const humanDecisionSubmission = useChatHumanDecisionSubmission({
		chatId,
		pendingDecision: activeRun?.pendingDecision,
	});
	// The SDK session owns transcript restoration; the decision lease only
	// supplies its pending snapshot and fences duplicate submissions.
	React.useEffect(() => {
		if (!error) return;
		const pendingMessages = humanDecisionSubmission.rollback();
		if (pendingMessages) setMessages(pendingMessages);
	}, [error, humanDecisionSubmission.rollback, setMessages]);
	const { runTurnAdmission } = useChatTurnAdmission({
		activeRun,
		isAiRequestPending,
		scopeKey: chatId,
	});
	const isRequestActive = React.useCallback(
		() => chat.status === "submitted" || chat.status === "streaming",
		[chat],
	);
	useResumeActiveChatRun({
		activeRun,
		chatId,
		enabled: isStoredChat && !isChatRequestPending,
		isRequestActive,
		resumeStream,
		workspaceId,
	});

	const persistedMessagesSeedKey = React.useMemo(
		() => getUIMessageSeedKey(sessionPersistedMessages),
		[sessionPersistedMessages],
	);
	const appliedPersistedMessagesSeedKeyRef = React.useRef(
		persistedMessagesSeedKey,
	);
	const previousChatIdRef = React.useRef(chatId);

	React.useEffect(() => {
		if (previousChatIdRef.current !== chatId) {
			previousChatIdRef.current = chatId;
			appliedPersistedMessagesSeedKeyRef.current = persistedMessagesSeedKey;
			setMessages(sessionPersistedMessages);
			return;
		}

		if (isChatRequestPending || isPersistedMessagesSyncing) {
			return;
		}

		setMessages((currentMessages) => {
			const currentMessagesSeedKey = getUIMessageSeedKey(currentMessages);
			const nextPersistedMessages = activeAssistantMessageId
				? removeChatMessageById(
						sessionPersistedMessages,
						activeAssistantMessageId,
					)
				: sessionPersistedMessages;
			const shouldUsePersistedMessages =
				currentMessages.length === 0 ||
				currentMessagesSeedKey === appliedPersistedMessagesSeedKeyRef.current ||
				(!activeRun && nextPersistedMessages.length > 0);

			if (shouldUsePersistedMessages) {
				appliedPersistedMessagesSeedKeyRef.current = persistedMessagesSeedKey;
				return nextPersistedMessages;
			}

			return normalizeChatMessages(currentMessages);
		});
	}, [
		activeRun,
		activeAssistantMessageId,
		chatId,
		isChatRequestPending,
		isPersistedMessagesSyncing,
		sessionPersistedMessages,
		persistedMessagesSeedKey,
		setMessages,
	]);

	const removeSentMessage = React.useCallback(
		(messageId: string) =>
			setMessages((messages) => removeChatMessageById(messages, messageId)),
		[setMessages],
	);
	const queuedFollowUpControls = useQueuedFollowUps({
		activeRun,
		session: queueSession,
		chatId,
		contextLabel,
		error,
		isChatRequestPending,
		isReplayPending: queueSnapshot.isReplayPending,
		onEditMessage: onEditQueuedMessage,
		removeSentMessage,
		sendMessage: sendQueuedMessage,
		workspaceId,
	});
	const isPersistedChatStreaming = Boolean(activeRun);
	const isChatUiPending =
		isChatRequestPending || isPersistedChatStreaming || isExternallyBlocked;
	const failure = useChatTurnFailure({
		activeRun,
		chatId,
		clearError,
		displayMessages,
		error,
		hasActiveReply: isChatUiPending,
		hidesRunError:
			isChatRequestPending || Boolean(activePendingBranchMessageId),
		progress: reconnectProgress,
		readLastRequest,
		unconfirmedSubmissions: unconfirmed.unconfirmedSubmissions,
		workspaceId,
	});
	const stopCurrentStream = useChatStop({
		activeRunId: activeRun?._id ?? null,
		cancelPreparedRequests,
		captureLocalStop,
		stopExternalRun,
		stopRequests,
	});
	// A send the server did not confirm keeps its message in the transcript
	// under its own id, with the error and Retry below it; the composer draft
	// is left alone. A turn that throws takes its optimistic message back. A
	// resubmission takes the same path with its own send, and shares its
	// hold-back signal with the rest of its Retry.
	const admitTurn = React.useCallback(
		(
			input: SubmitRendererChatTurnInput,
			send: SendChatTurn,
			holdBack: AbortController,
		) =>
			runPreparedRequest((preparation) =>
				runTurnAdmission(async (admission) => {
					let optimisticMessageId: string | null = null;
					const turn = () =>
						submitChatTurn({
							...input,
							signal: AbortSignal.any([preparation, holdBack.signal]),
							chatId,
							admitQueuedMessage,
							currentRunAdmission: admission,
							activeRun,
							enqueueQueuedMessage,
							enqueueStoppedFollowUp,
							keepUnsentTurn: unconfirmed.keepUnsent,
							onOptimisticMessage: (message) => {
								optimisticMessageId = message.id;
								commitOptimisticMessage({ message });
							},
							onQueuedMessageSaved: queuedFollowUpControls.onQueuedMessageSaved,
							sendMessage: (message, options) => {
								recordRequest({ kind: "submit" });
								return send(message, options);
							},
							workspaceId,
						});
					try {
						return await holdBackOnFailure(holdBack, turn);
					} catch (error) {
						if (optimisticMessageId) {
							rollbackOptimisticMessage(optimisticMessageId);
						}
						throw error;
					}
				}),
			),
		[
			admitQueuedMessage,
			chatId,
			commitOptimisticMessage,
			activeRun,
			enqueueQueuedMessage,
			enqueueStoppedFollowUp,
			queuedFollowUpControls.onQueuedMessageSaved,
			recordRequest,
			rollbackOptimisticMessage,
			runPreparedRequest,
			runTurnAdmission,
			unconfirmed.keepUnsent,
			workspaceId,
		],
	);
	const submitTurn = React.useCallback(
		(input: SubmitRendererChatTurnInput) =>
			admitTurn(
				input,
				unconfirmed.trackSubmission(sendMessage),
				new AbortController(),
			),
		[admitTurn, sendMessage, unconfirmed.trackSubmission],
	);
	// Retry for unconfirmed submissions: each is a turn again, with a fresh
	// token, under its own id and request.
	const resubmitUnconfirmed = React.useCallback(
		() =>
			unconfirmed.resubmitAll((submission, { holdBack, send }) => {
				const { files, metadata, requestBody, text } = submission.message;
				return admitTurn(
					{
						attachedFiles: restoreChatAttachments(files),
						buildRequestBody: async () => ({
							...requestBody,
							convexToken: await getCachedConvexToken(),
							workspaceId,
						}),
						metadata,
						onRequestPrepared: () => undefined,
						origin: {
							kind: "resubmit",
							messageId: submission.input.messageId,
						},
						text,
					},
					send,
					holdBack,
				);
			}),
		[admitTurn, unconfirmed.resubmitAll, workspaceId],
	);
	const updateQueuedTurn = React.useCallback(
		(input: UpdateQueuedRendererChatTurnInput) =>
			runPreparedRequest(async (signal) => {
				const editDraft = queuedFollowUpControls.editDraft;
				if (!editDraft || !workspaceId) {
					throw new Error("Cannot edit queued message without a workspace.");
				}

				const requestBody = await input.buildRequestBody();
				if (signal.aborted) return false;
				const updatedQueuedMessage = await updateQueuedMessage({
					workspaceId,
					chatId,
					queuedMessageId: editDraft._id,
					claimVersion: editDraft.claimVersion,
					message: toQueuedUserMessageInput({
						files: getReadyFileParts(input.attachedFiles),
						messageId: editDraft.messageId,
						metadata: input.metadata,
						requestBody,
						text: input.text,
					}),
				});
				if (
					!queuedFollowUpControls.finishQueuedMessageEdit(updatedQueuedMessage)
				) {
					return false;
				}

				input.onRequestPrepared?.({
					localCapabilitySession: requestBody.localCapabilitySession,
					requestBody,
				});
				return true;
			}),
		[
			chatId,
			queuedFollowUpControls.editDraft,
			queuedFollowUpControls.finishQueuedMessageEdit,
			runPreparedRequest,
			updateQueuedMessage,
			workspaceId,
		],
	);
	const submitHumanDecision = React.useCallback(
		async (response: HostedHumanDecisionResponse): Promise<boolean> => {
			const decision = pendingHumanDecision;
			const resolution =
				decision?.type === "tool_approval" && response.type === "tool_approval"
					? {
							type: "approval" as const,
							approvalId: decision.approvalId,
							approved: response.approved,
						}
					: decision?.type === "user_question" &&
							response.type === "user_question"
						? {
								type: "answer" as const,
								answer: response.answer,
								toolCallId: decision.toolCallId,
							}
						: null;
			if (!decision || !resolution || isPreparingRequest) return false;
			if (!activeRun) {
				throw new Error("A decision requires an active assistant run.");
			}
			const runId = activeRun._id;
			// Everything up to `begin` runs synchronously within the call, so a
			// second decision of this chat is fenced before either request starts.
			const pendingMessages = prepareRendererHumanDecisionMessages({
				decision,
				messages: displayMessages,
			});
			const submission = humanDecisionSubmission.begin({
				decision,
				messages: pendingMessages,
			});
			if (!submission) return false;

			return runPreparedRequest(async (signal) => {
				let resolvedLocally = false;
				try {
					const requestBody = await buildCurrentRequestBody();
					if (signal.aborted) {
						submission.release();
						return false;
					}
					const body = { ...requestBody, continueRunId: runId };
					clearError();
					setMessages(pendingMessages);
					recordRequest({ kind: "human_decision", response });
					resolvedLocally = true;
					if (resolution.type === "approval") {
						await addToolApprovalResponse({
							id: resolution.approvalId,
							approved: resolution.approved,
							reason: resolution.approved
								? "Approved by user."
								: "Denied by user.",
							options: { body },
						});
						return true;
					}
					await addToolOutput({
						tool: HOSTED_REQUEST_USER_INPUT_TOOL_NAME,
						toolCallId: resolution.toolCallId,
						output: { answer: resolution.answer },
					});
					if (signal.aborted) return false;
					// An unconfirmed answer keeps its error on the chat, with Retry.
					const outcome = await sendMessage(undefined, { body });
					return outcome === "accepted";
				} catch (error) {
					if (resolvedLocally) {
						const messages = submission.rollback();
						if (messages) setMessages(messages);
					} else submission.release();
					throw error;
				}
			});
		},
		[
			addToolApprovalResponse,
			addToolOutput,
			buildCurrentRequestBody,
			clearError,
			activeRun,
			displayMessages,
			humanDecisionSubmission.begin,
			isPreparingRequest,
			pendingHumanDecision,
			recordRequest,
			runPreparedRequest,
			sendMessage,
			setMessages,
		],
	);
	const deleteMessage = React.useCallback(
		async (messageId: string) => {
			// A message the server never confirmed is discarded locally.
			if (unconfirmed.discard(messageId)) return;
			if (isChatUiPending) {
				await stopCurrentStream();
			}

			setPendingBranchMessageId(messageId);
			branchMessagesFrom({ messageId });
			if (!workspaceId) {
				return;
			}

			try {
				await branchFromMessage({ workspaceId, chatId, messageId });
			} catch (error) {
				setPendingBranchMessageId(null);
				throw error;
			}
		},
		[
			branchFromMessage,
			branchMessagesFrom,
			chatId,
			isChatUiPending,
			stopCurrentStream,
			unconfirmed.discard,
			workspaceId,
		],
	);
	const regenerateTurn = React.useCallback(
		async (input: RegenerateRendererChatTurnInput) => {
			if (isChatUiPending) {
				await stopCurrentStream();
			}

			await runPreparedRequest(async (signal) => {
				const requestBody = await buildCurrentRequestBody();
				if (signal.aborted) return false;
				recordRequest({
					kind: "regenerate",
					assistantMessageId: input.assistantMessageId,
				});
				await regenerate({
					body: requestBody,
					messageId: input.assistantMessageId,
				});
			});
		},
		[
			buildCurrentRequestBody,
			isChatUiPending,
			recordRequest,
			regenerate,
			runPreparedRequest,
			stopCurrentStream,
		],
	);
	// Re-sends the chat's last user message when its turn saved no answer. The
	// server stores an unsaved message once and reuses a saved one.
	const resendLastMessage = React.useCallback(async () => {
		await runPreparedRequest(async (signal) => {
			const requestBody = await buildCurrentRequestBody();
			if (signal.aborted) return;
			recordRequest({ kind: "resend" });
			await regenerate({ body: requestBody });
		});
	}, [buildCurrentRequestBody, recordRequest, regenerate, runPreparedRequest]);
	// Re-sends a desktop-local tool continuation whose acceptance never
	// arrived; its outputs stay handed off, so only an explicit Retry resends.
	const continueLocalTools = React.useCallback(
		async ({ runId }: { runId: Id<"assistantRuns"> }) => {
			await runPreparedRequest(async (signal) => {
				const requestBody = await buildCurrentRequestBody();
				if (signal.aborted) return;
				recordRequest({ kind: "local_tool_continuation", runId });
				await sendMessage(undefined, {
					body: { ...requestBody, continueRunId: runId },
				});
			});
		},
		[buildCurrentRequestBody, recordRequest, runPreparedRequest, sendMessage],
	);
	const { retryFailedTurn: retryFailure } = failure;
	const retryFailedTurn = React.useCallback(
		() =>
			retryFailure({
				human_decision: ({ response }) => submitHumanDecision(response),
				local_tool_continuation: continueLocalTools,
				regenerate: regenerateTurn,
				resend: resendLastMessage,
				resubmit: resubmitUnconfirmed,
			}),
		[
			continueLocalTools,
			regenerateTurn,
			resendLastMessage,
			retryFailure,
			resubmitUnconfirmed,
			submitHumanDecision,
		],
	);
	React.useEffect(() => {
		if (isChatRequestPending || isPersistedMessagesSyncing) return;
		void recoverLocalToolCalls({
			buildRequestBody: buildContinuationRequestBody,
			onExecutionError: (error) => {
				logError({
					event: "client.error",
					error,
					message: "Failed to recover a local capability tool call",
				});
			},
			run: activeRun,
		}).catch((error: unknown) => {
			logError({
				event: "client.error",
				error,
				message: "Failed to continue a recovered local capability run",
			});
		});
	}, [
		activeRun,
		buildContinuationRequestBody,
		isChatRequestPending,
		isPersistedMessagesSyncing,
		recoverLocalToolCalls,
	]);

	// Commands report their own failures, once for every surface, the way Stop
	// does.
	const commands = React.useMemo(() => {
		const report = (message: string, notice?: string) => (error: unknown) => {
			logError({ event: "client.error", error, message });
			toast.error(
				notice ??
					(error instanceof Error
						? getChatErrorDisplayMessage(error)
						: message),
			);
		};
		return {
			deleteMessage: (messageId: string) => {
				void deleteMessage(messageId).catch(
					report(
						`Failed to delete ${contextLabel} message`,
						"Failed to delete message",
					),
				);
			},
			stop: () => {
				void stopCurrentStream().catch(
					report(`Failed to stop ${contextLabel} stream`),
				);
			},
			regenerateTurn: (assistantMessageId: string) =>
				regenerateTurn({ assistantMessageId }).catch(
					report(`Failed to regenerate ${contextLabel} message`),
				),
			retryFailedTurn: () =>
				retryFailedTurn().catch(
					report(`Failed to retry ${contextLabel} reply`),
				),
			submitHumanDecision: (response: HostedHumanDecisionResponse) =>
				submitHumanDecision(response).then(
					() => undefined,
					report(`Failed to submit ${contextLabel} decision`),
				),
		};
	}, [
		contextLabel,
		deleteMessage,
		regenerateTurn,
		retryFailedTurn,
		stopCurrentStream,
		submitHumanDecision,
	]);

	return {
		compactionActivity,
		hasEarlierMessages,
		isLoadingEarlierMessages,
		loadEarlierMessages,
		activeRun,
		canStop: isChatUiPending,
		latestSentMessageId,
		deleteMessage: commands.deleteMessage,
		displayMessages,
		editDraft: queuedFollowUpControls.editDraft,
		error: failure.error,
		reconnectState: failure.reconnectState,
		handleStop: commands.stop,
		isPreparingRequest,
		isQueuedMessageEditCurrent:
			queuedFollowUpControls.isQueuedMessageEditCurrent,
		isResumingQueuedFollowUps: queuedFollowUpControls.isResumingQueuedFollowUps,
		onQueuedFollowUpsReorder: queuedFollowUpControls.onQueuedFollowUpsReorder,
		onQueuedFollowUpsResume: queuedFollowUpControls.onQueuedFollowUpsResume,
		pendingHumanDecision,
		queuedFollowUps: queuedFollowUpControls.queuedFollowUps,
		runPlan: runPlan ?? null,
		regenerateTurn: commands.regenerateTurn,
		retryFailedTurn: commands.retryFailedTurn,
		restoreEditedQueuedMessage:
			queuedFollowUpControls.restoreEditedQueuedMessage,
		setMessages,
		streamingMessageIds,
		submitHumanDecision: commands.submitHumanDecision,
		submitTurn,
		updateQueuedTurn,
	};
};
