import { useChat } from "@ai-sdk/react";
import type { HostedHumanDecisionResponse } from "@workspace/ai/hosted-human-decision";
import { HOSTED_REQUEST_USER_INPUT_TOOL_NAME } from "@workspace/ai/hosted-user-question";
import type { LocalCapabilitySession } from "@workspace/ai/local-capability-session";
import type { UIMessage } from "ai";
import { useMutation } from "convex/react";
import * as React from "react";
import {
	getReadyFileParts,
	restoreChatAttachments,
} from "@/components/ai-elements/file-attachment-utils";
import type { AttachableAssistantRunQueryResult } from "@/lib/attachable-assistant-run";
import { normalizeChatMessages } from "@/lib/chat-message-state";
import { toQueuedUserMessageInput } from "@/lib/chat-queue";
import type { QueuedFollowUpMessage } from "@/lib/chat-queued-followups";
import type {
	ChatRequestBody,
	ChatRequestContext,
} from "@/lib/chat-request-preparation";
import { getUIMessageSeedKey } from "@/lib/chat-snapshot";
import {
	holdBackOnFailure,
	removeChatMessageById,
	type SendChatTurn,
	submitChatTurn,
} from "@/lib/chat-submit-session";
import { applyPendingBranchReplacement } from "@/lib/chat-thread";
import { getCachedConvexToken } from "@/lib/convex-token";
import { executeDesktopLocalToolCall } from "@/lib/desktop-local-tool-call";
import { recoverPendingLocalCapabilityToolCalls } from "@/lib/local-capability-run-recovery";
import { logError } from "@/lib/logger";
import { prepareRendererUserQuestionMessages } from "@/lib/renderer-chat-session";
import { ChatSendUnconfirmedError } from "@/lib/resumable-chat-transport";
import { api } from "../../../../convex/_generated/api";
import type { Id } from "../../../../convex/_generated/dataModel";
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

type SubmitUserQuestionAnswerInput = {
	answer: string;
	onRequestPrepared?: (requestBody: ChatRequestContext) => void;
};

type SubmitHumanDecisionInput = {
	response: HostedHumanDecisionResponse;
	onRequestPrepared?: (requestBody: ChatRequestContext) => void;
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
	localCapabilitySession,
	historyEnabled = true,
	onEditQueuedMessage,
	resumeEnabled = true,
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
	localCapabilitySession: LocalCapabilitySession | null;
	onEditQueuedMessage: (message: QueuedFollowUpMessage) => void;
	historyEnabled?: boolean;
	resumeEnabled?: boolean;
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
		resendMessage,
		sendMessage,
		sendQueuedMessage,
		fileStorage: localFileStorage,
		latestRequestBodyRef,
		reconnectProgress,
		captureLocalStop,
		stopRequests,
	} = useWorkspaceChatClient({
		chatId,
		workspaceId,
		onQueuedAcceptance: queueSession.accept,
	});
	const pendingUserQuestionRollbackRef = React.useRef<{
		assistantMessageId: string;
		chatId: string;
		messages: UIMessage[];
		toolCallId: string;
	} | null>(null);
	const recoveredLocalToolCallsRef = React.useRef(new Set<string>());
	const {
		messages,
		setMessages,
		regenerate,
		error,
		status,
		resumeStream,
		addToolOutput,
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
		chatId: historyEnabled ? chatId : null,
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
		localMessageIds,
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
	const { runTurnAdmission } = useChatTurnAdmission({
		activeRun,
		isAiRequestPending,
		scopeKey: chatId,
	});
	React.useEffect(() => {
		const rollback = pendingUserQuestionRollbackRef.current;
		if (!error || !rollback) return;
		if (rollback.chatId !== chatId) {
			pendingUserQuestionRollbackRef.current = null;
			return;
		}
		pendingUserQuestionRollbackRef.current = null;
		setMessages(rollback.messages);
	}, [chatId, error, setMessages]);
	React.useEffect(() => {
		const rollback = pendingUserQuestionRollbackRef.current;
		if (!rollback) return;
		if (rollback.chatId !== chatId) {
			pendingUserQuestionRollbackRef.current = null;
			return;
		}
		const pendingDecision = activeRun?.pendingDecision;
		if (
			pendingDecision?.type === "user_question" &&
			pendingDecision.assistantMessageId === rollback.assistantMessageId &&
			pendingDecision.toolCallId === rollback.toolCallId
		) {
			return;
		}
		pendingUserQuestionRollbackRef.current = null;
	}, [activeRun?.pendingDecision, chatId]);
	useResumeActiveChatRun({
		activeRun,
		chatId,
		enabled: resumeEnabled && !isChatRequestPending,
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
		latestRequestBodyRef,
		localMessageIds,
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
		unconfirmedSubmissions: unconfirmed.unconfirmedSubmissions,
		workspaceId,
	});
	const { recordRequest } = failure;
	const { handleStop, stopCurrentStream } = useChatStop({
		activeRunId: activeRun?._id ?? null,
		cancelPreparedRequests,
		captureLocalStop,
		contextLabel,
		stopExternalRun,
		stopRequests,
	});
	// A send the server did not confirm keeps its message in the transcript
	// under its own id, with the error and Retry below it; the composer draft
	// is left alone. The failure still releases the admission boundary. A
	// resubmission takes the same path with its own send and hold-back signal.
	const admitTurn = React.useCallback(
		(
			input: SubmitRendererChatTurnInput,
			send: SendChatTurn,
			holdBack?: AbortController,
		) =>
			runPreparedRequest((preparation) =>
				runTurnAdmission(async (admission) => {
					let optimisticMessageId: string | null = null;
					const turn = () =>
						submitChatTurn({
							...input,
							signal: holdBack
								? AbortSignal.any([preparation, holdBack.signal])
								: preparation,
							chatId,
							currentRunAdmission:
								admission.status === "current_run"
									? {
											admitQueuedMessage,
											beginDirectSubmission: admission.beginDirectSubmission,
											completeQueuedAdmission:
												admission.completeQueuedAdmission,
											status: "current_run",
										}
									: admission,
							activeRun,
							enqueueQueuedMessage,
							enqueueStoppedFollowUp,
							keepUnsentTurn: unconfirmed.keepUnsent,
							onOptimisticMessage: (message) => {
								optimisticMessageId = message.id;
								commitOptimisticMessage({ message });
							},
							onQueuedMessageSaved: queuedFollowUpControls.onQueuedMessageSaved,
							sendMessage: send,
							workspaceId,
						});
					try {
						return await (holdBack
							? holdBackOnFailure(holdBack, turn)
							: turn());
					} catch (error) {
						if (
							optimisticMessageId &&
							!(error instanceof ChatSendUnconfirmedError)
						) {
							rollbackOptimisticMessage(optimisticMessageId);
						}
						throw error;
					}
				}),
			).catch((error: unknown) => {
				if (error instanceof ChatSendUnconfirmedError) {
					return { status: "sent" } as const;
				}
				throw error;
			}),
		[
			admitQueuedMessage,
			chatId,
			commitOptimisticMessage,
			activeRun,
			enqueueQueuedMessage,
			enqueueStoppedFollowUp,
			queuedFollowUpControls.onQueuedMessageSaved,
			rollbackOptimisticMessage,
			runPreparedRequest,
			runTurnAdmission,
			unconfirmed.keepUnsent,
			workspaceId,
		],
	);
	const submitTurn = React.useCallback(
		(input: SubmitRendererChatTurnInput) =>
			admitTurn(input, unconfirmed.trackSubmission(sendMessage)),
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
						editingMessageId: null,
						messageId: submission.input.messageId,
						metadata,
						onRequestPrepared: () => undefined,
						text,
					},
					send,
					holdBack,
				);
			}),
		[admitTurn, unconfirmed.resubmitAll, workspaceId],
	);
	const submitUserQuestionAnswer = React.useCallback(
		({ answer, onRequestPrepared }: SubmitUserQuestionAnswerInput) => {
			if (
				pendingHumanDecision?.type !== "user_question" ||
				isPreparingRequest
			) {
				return Promise.resolve(false);
			}
			if (!activeRun) {
				return Promise.reject(
					new Error("Answering a question requires an active assistant run."),
				);
			}

			return runPreparedRequest(async (signal) => {
				const requestBody = await buildCurrentRequestBody();
				if (signal.aborted) return false;
				latestRequestBodyRef.current = requestBody;
				onRequestPrepared?.(requestBody);
				const pendingMessages = prepareRendererUserQuestionMessages({
					decision: pendingHumanDecision,
					messages: displayMessages,
				});
				clearError();
				pendingUserQuestionRollbackRef.current = {
					assistantMessageId: pendingHumanDecision.assistantMessageId,
					chatId,
					messages: pendingMessages,
					toolCallId: pendingHumanDecision.toolCallId,
				};
				setMessages(pendingMessages);
				try {
					await addToolOutput({
						tool: HOSTED_REQUEST_USER_INPUT_TOOL_NAME,
						toolCallId: pendingHumanDecision.toolCallId,
						output: { answer },
					});
					if (signal.aborted) return false;
					await sendMessage(undefined, {
						body: {
							...requestBody,
							continueRunId: activeRun._id,
						},
					});
					return true;
				} catch (error) {
					pendingUserQuestionRollbackRef.current = null;
					setMessages(pendingMessages);
					throw error;
				}
			});
		},
		[
			addToolOutput,
			buildCurrentRequestBody,
			clearError,
			chatId,
			activeRun,
			displayMessages,
			isPreparingRequest,
			pendingHumanDecision,
			runPreparedRequest,
			sendMessage,
			setMessages,
			latestRequestBodyRef,
		],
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

				latestRequestBodyRef.current = requestBody;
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
			latestRequestBodyRef,
		],
	);
	const submitToolApproval = React.useCallback(
		({
			approved,
			onRequestPrepared,
		}: {
			approved: boolean;
			onRequestPrepared?: (requestBody: ChatRequestContext) => void;
		}) => {
			if (
				pendingHumanDecision?.type !== "tool_approval" ||
				isPreparingRequest
			) {
				return Promise.resolve(false);
			}
			if (!activeRun) {
				return Promise.reject(
					new Error("Tool approval requires an active assistant run."),
				);
			}

			return runPreparedRequest(async (signal) => {
				const requestBody = await buildCurrentRequestBody();
				if (signal.aborted) return false;
				latestRequestBodyRef.current = requestBody;
				onRequestPrepared?.(requestBody);
				await addToolApprovalResponse({
					id: pendingHumanDecision.approvalId,
					approved,
					reason: approved ? "Approved by user." : "Denied by user.",
					options: {
						body: {
							...requestBody,
							continueRunId: activeRun._id,
						},
					},
				});
				return true;
			});
		},
		[
			addToolApprovalResponse,
			buildCurrentRequestBody,
			activeRun,
			isPreparingRequest,
			pendingHumanDecision,
			runPreparedRequest,
			latestRequestBodyRef,
		],
	);
	const submitHumanDecision = React.useCallback(
		({ onRequestPrepared, response }: SubmitHumanDecisionInput) =>
			response.type === "user_question"
				? submitUserQuestionAnswer({
						answer: response.answer,
						onRequestPrepared,
					})
				: submitToolApproval({
						approved: response.approved,
						onRequestPrepared,
					}),
		[submitToolApproval, submitUserQuestionAnswer],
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
				latestRequestBodyRef.current = requestBody;
				recordRequest({
					kind: "regenerate",
					assistantMessageId: input.assistantMessageId,
				});
				await Promise.resolve(
					regenerate({
						body: requestBody,
						messageId: input.assistantMessageId,
					}),
				);
			});
		},
		[
			buildCurrentRequestBody,
			isChatUiPending,
			recordRequest,
			regenerate,
			runPreparedRequest,
			stopCurrentStream,
			latestRequestBodyRef,
		],
	);
	// Re-sends the chat's last user message when its turn saved no answer. The
	// server stores an unsaved message once and reuses a saved one.
	const resendLastMessage = React.useCallback(async () => {
		await runPreparedRequest(async (signal) => {
			const requestBody = await buildCurrentRequestBody();
			if (signal.aborted) return;
			latestRequestBodyRef.current = requestBody;
			recordRequest({ kind: "resend" });
			await regenerate({ body: requestBody });
		});
	}, [
		buildCurrentRequestBody,
		latestRequestBodyRef,
		recordRequest,
		regenerate,
		runPreparedRequest,
	]);
	const { retryFailedTurn: retryFailure } = failure;
	const retryFailedTurn = React.useCallback(
		() =>
			retryFailure({
				regenerate: regenerateTurn,
				resend: resendLastMessage,
				resubmit: resubmitUnconfirmed,
			}),
		[regenerateTurn, resendLastMessage, retryFailure, resubmitUnconfirmed],
	);
	React.useEffect(() => {
		const recoverPendingLocalCapabilityCalls = async () => {
			try {
				await recoverPendingLocalCapabilityToolCalls({
					buildRequestBody: buildContinuationRequestBody,
					claimedRecoveryKeys: recoveredLocalToolCallsRef.current,
					executeToolCall: ({ localCapabilitySession, toolCall }) =>
						executeDesktopLocalToolCall({
							fetchImpl: fetch,
							fileStorage: localFileStorage,
							localCapabilitySession,
							toolCall,
						}),
					onExecutionError: (error) => {
						logError({
							event: "client.error",
							error,
							message: "Failed to recover a local capability tool call",
						});
					},
					run: activeRun,
					setLatestRequestBody: (requestBody) => {
						latestRequestBodyRef.current = requestBody;
					},
					submitToolOutput: addToolOutput,
				});
			} catch (error) {
				logError({
					event: "client.error",
					error,
					message: "Failed to continue a recovered local capability run",
				});
			}
		};

		void recoverPendingLocalCapabilityCalls();
	}, [
		addToolOutput,
		activeRun,
		buildContinuationRequestBody,
		localFileStorage,
		latestRequestBodyRef,
	]);

	return {
		compactionActivity,
		hasEarlierMessages,
		isLoadingEarlierMessages,
		loadEarlierMessages,
		activeRun,
		canStop: isChatUiPending,
		latestSentMessageId,
		deleteMessage,
		displayMessages,
		editDraft: queuedFollowUpControls.editDraft,
		error: failure.error,
		reconnectState: failure.reconnectState,
		handleStop,
		isChatRequestPending,
		isPreparingRequest,
		isQueuedMessageEditCurrent:
			queuedFollowUpControls.isQueuedMessageEditCurrent,
		isResumingQueuedFollowUps: queuedFollowUpControls.isResumingQueuedFollowUps,
		onQueuedFollowUpsReorder: queuedFollowUpControls.onQueuedFollowUpsReorder,
		onQueuedFollowUpsResume: queuedFollowUpControls.onQueuedFollowUpsResume,
		pendingHumanDecision,
		queuedFollowUps: queuedFollowUpControls.queuedFollowUps,
		runPlan: runPlan ?? null,
		regenerateTurn,
		retryFailedTurn,
		restoreEditedQueuedMessage:
			queuedFollowUpControls.restoreEditedQueuedMessage,
		setMessages,
		status,
		streamingMessageIds,
		submitHumanDecision,
		submitTurn,
		updateQueuedTurn,
	};
};
