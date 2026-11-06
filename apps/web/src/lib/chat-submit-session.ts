import type { ChatMessageMetadata } from "@workspace/ai/chat-message-metadata";
import type { LocalCapabilitySession } from "@workspace/ai/local-capability-session";
import type { FileUIPart, UIMessage } from "ai";
import { z } from "zod";
import type { ChatAttachment } from "@/components/ai-elements/file-attachment-utils";
import { getReadyFileParts } from "@/components/ai-elements/file-attachment-utils";
import type { AttachableAssistantRun } from "@/lib/attachable-assistant-run";
import { createChatUserMessage } from "@/lib/chat-message-state";
import {
	createQueuedUserMessageId,
	toQueuedUserMessageInput,
} from "@/lib/chat-queue";
import type { QueuedFollowUpMessage } from "@/lib/chat-queued-followups";
import { ChatStopFence } from "@/lib/chat-request-coordinator";
import type {
	ChatRequestContext,
	TurnRequestBody,
} from "@/lib/chat-request-preparation";
import type { FollowUpBehavior } from "@/lib/follow-up-behavior";
import { logError } from "@/lib/logger";
import type { Id } from "../../../../convex/_generated/dataModel";

type SubmitChatTurnMessage = {
	files?: FileUIPart[];
	messageId?: string;
	metadata?: ChatMessageMetadata;
	text: string;
};

export type EnqueueQueuedChatTurn = (args: {
	workspaceId: Id<"workspaces">;
	chatId: string;
	runId: Id<"assistantRuns">;
	message: ReturnType<typeof toQueuedUserMessageInput>;
}) => Promise<QueuedFollowUpMessage>;

export type AdmitQueuedChatTurn = (args: {
	workspaceId: Id<"workspaces">;
	chatId: string;
	message: ReturnType<typeof toQueuedUserMessageInput>;
}) => Promise<
	| {
			status: "queued";
			queuedMessage: QueuedFollowUpMessage;
	  }
	| { status: "no_active" }
>;

export type EnqueueStoppedChatTurn = (args: {
	workspaceId: Id<"workspaces">;
	chatId: string;
	message: ReturnType<typeof toQueuedUserMessageInput>;
	stoppedRunIds: Id<"assistantRuns">[];
}) => Promise<boolean>;

export type CurrentRunAdmission =
	| { status: "canceled" }
	| {
			beginDirectSubmission: () => void;
			completeQueuedAdmission: () => void;
			status: "direct";
	  }
	| {
			admitQueuedMessage: AdmitQueuedChatTurn;
			beginDirectSubmission: () => void;
			completeQueuedAdmission: () => void;
			status: "current_run";
	  };

export type SendChatTurn = (
	message: SubmitChatTurnMessage,
	options: { body: TurnRequestBody & ChatRequestContext },
) => Promise<unknown> | unknown;

// Keeps a turn durably without sending it; Retry sends it later.
export type KeepUnsentChatTurn = (...args: Parameters<SendChatTurn>) => void;

export type SubmitChatTurnResult =
	| {
			status: "canceled";
	  }
	| {
			status: "queued";
	  }
	| {
			status: "sent";
	  }
	| {
			status: "unsent";
	  };

const assistantRunNoLongerActiveErrorSchema = z.union([
	z.object({ code: z.literal("ASSISTANT_RUN_NOT_ACTIVE") }),
	z.object({
		data: z.object({ code: z.literal("ASSISTANT_RUN_NOT_ACTIVE") }),
	}),
	z.object({
		message: z.string().includes("ASSISTANT_RUN_NOT_ACTIVE"),
	}),
]);

const isAssistantRunNoLongerActiveError = (error: unknown) =>
	assistantRunNoLongerActiveErrorSchema.safeParse(error).success;

// Runs a turn that later turns of the same Retry wait on. When it does not
// go through (it fails, is canceled, or is kept unsent), `holdBack` aborts
// before the turn settles, and so before admission releases the next one.
export const holdBackOnFailure = async (
	holdBack: AbortController,
	turn: () => Promise<SubmitChatTurnResult>,
) => {
	try {
		const result = await turn();
		if (result.status === "canceled" || result.status === "unsent") {
			holdBack.abort();
		}
		return result;
	} catch (error) {
		holdBack.abort();
		throw error;
	}
};

export const removeChatMessageById = (
	messages: UIMessage[],
	messageId: string,
) => messages.filter((message) => message.id !== messageId);

export const submitChatTurn = async ({
	attachedFiles,
	buildRequestBody,
	chatId,
	continueRunId,
	currentRunAdmission,
	activeRun,
	editingMessageId,
	enqueueQueuedMessage,
	enqueueStoppedFollowUp,
	followUpBehaviorOverride,
	keepUnsentTurn,
	messageId,
	metadata,
	onOptimisticMessage,
	onRequestPrepared,
	onQueuedMessageSaved,
	sendMessage,
	signal,
	text,
	workspaceId,
}: {
	attachedFiles: ChatAttachment[];
	buildRequestBody: () => Promise<TurnRequestBody>;
	chatId: string;
	continueRunId?: Id<"assistantRuns">;
	currentRunAdmission: CurrentRunAdmission;
	activeRun: Pick<AttachableAssistantRun, "_id"> | null;
	editingMessageId: string | null;
	enqueueQueuedMessage: EnqueueQueuedChatTurn;
	enqueueStoppedFollowUp: EnqueueStoppedChatTurn;
	followUpBehaviorOverride?: FollowUpBehavior;
	keepUnsentTurn: KeepUnsentChatTurn;
	// The stored id of a submission sent again: the turn keeps it whether it
	// is sent or queued, and its message is already shown.
	messageId?: string;
	metadata?: ChatMessageMetadata;
	onOptimisticMessage: (message: UIMessage) => void;
	onRequestPrepared: (args: {
		localCapabilitySession: LocalCapabilitySession | null;
		requestBody: TurnRequestBody;
	}) => void;
	onQueuedMessageSaved?: (args: {
		followUpBehaviorOverride?: FollowUpBehavior;
		queuedMessage: QueuedFollowUpMessage;
	}) => Promise<void> | void;
	sendMessage: SendChatTurn;
	signal: AbortSignal;
	text: string;
	workspaceId: Id<"workspaces"> | null;
}): Promise<SubmitChatTurnResult> => {
	if (currentRunAdmission.status === "canceled") {
		return { status: "canceled" };
	}
	const queuedActiveRun = continueRunId ? null : activeRun;
	const shouldAdmitCurrentRun =
		!continueRunId && currentRunAdmission.status === "current_run";
	const readyFiles = getReadyFileParts(attachedFiles);
	const filePayload = readyFiles.length > 0 ? { files: readyFiles } : {};
	const queuedMessageId =
		editingMessageId === null
			? (messageId ??
				(queuedActiveRun || shouldAdmitCurrentRun
					? createQueuedUserMessageId()
					: null))
			: null;

	const requestBody = await buildRequestBody();
	const queuedMessageInput = () =>
		toQueuedUserMessageInput({
			files: readyFiles,
			messageId: editingMessageId ?? queuedMessageId ?? undefined,
			metadata,
			requestBody,
			text,
		});
	const completeQueuedAdmission = () =>
		currentRunAdmission.completeQueuedAdmission();
	// Stop was pressed before this turn was sent: it is neither sent nor lost.
	// It waits paused behind the run Stop stopped; with no such run to wait
	// behind (none was stopped, or a newer run started) it is kept unsent,
	// with Retry. An edit returns to the composer.
	const keepStoppedTurn = async (): Promise<SubmitChatTurnResult> => {
		const fence = signal.reason;
		if (!(fence instanceof ChatStopFence) || editingMessageId !== null) {
			return { status: "canceled" };
		}
		const stoppedRunIds = await fence.stoppedRunIds;
		const message = queuedMessageInput();
		let queued = false;
		if (workspaceId && stoppedRunIds.length > 0) {
			try {
				queued = await enqueueStoppedFollowUp({
					workspaceId,
					chatId,
					message,
					stoppedRunIds: [...stoppedRunIds],
				});
			} catch (error) {
				// A refused mutation saved nothing (a lost connection is retried,
				// not refused), so the turn is kept unsent under the same id.
				logError({
					event: "client.error",
					error,
					message: "Failed to queue a follow-up interrupted by Stop",
				});
			}
		}
		completeQueuedAdmission();
		if (queued) return { status: "queued" };
		keepUnsentTurn(
			{ messageId: message.messageId, metadata, text, ...filePayload },
			{ body: requestBody },
		);
		return { status: "unsent" };
	};
	if (signal.aborted) return await keepStoppedTurn();
	onRequestPrepared({
		localCapabilitySession: requestBody.localCapabilitySession,
		requestBody,
	});

	const completeQueuedSubmission = async (
		queuedMessage: QueuedFollowUpMessage,
	): Promise<SubmitChatTurnResult> => {
		completeQueuedAdmission();
		if (!signal.aborted && queuedMessageId && onQueuedMessageSaved) {
			await onQueuedMessageSaved({
				followUpBehaviorOverride,
				queuedMessage,
			});
		}
		return { status: "queued" };
	};

	let exactActiveRunBecameStale = false;
	if (queuedActiveRun && workspaceId) {
		try {
			const queuedMessage = await enqueueQueuedMessage({
				workspaceId,
				chatId,
				runId: queuedActiveRun._id,
				message: queuedMessageInput(),
			});
			return await completeQueuedSubmission(queuedMessage);
		} catch (error) {
			if (!isAssistantRunNoLongerActiveError(error)) {
				throw error;
			}
			exactActiveRunBecameStale = true;
		}
	}

	if (signal.aborted) return await keepStoppedTurn();
	if (
		(!queuedActiveRun || exactActiveRunBecameStale) &&
		currentRunAdmission.status === "current_run" &&
		workspaceId
	) {
		const admission = await currentRunAdmission.admitQueuedMessage({
			workspaceId,
			chatId,
			message: queuedMessageInput(),
		});
		if (admission.status === "queued") {
			return await completeQueuedSubmission(admission.queuedMessage);
		}
	}

	if (signal.aborted) return await keepStoppedTurn();
	const normalMessageId = editingMessageId ?? messageId ?? crypto.randomUUID();
	const optimisticMessage =
		editingMessageId === null && messageId === undefined
			? createChatUserMessage({
					files: readyFiles,
					id: normalMessageId,
					metadata,
					text,
				})
			: null;
	if (optimisticMessage) {
		onOptimisticMessage(optimisticMessage);
	}

	const outgoingMessage = {
		messageId: normalMessageId,
		text,
		metadata,
		...filePayload,
	};
	// Marks the turn as sent only now that it dispatches. A continuation of an
	// admitted current run is not a new submission.
	if (currentRunAdmission.status === "direct" || !continueRunId) {
		currentRunAdmission.beginDirectSubmission();
	}
	await Promise.resolve(
		sendMessage(outgoingMessage, {
			body: continueRunId ? { ...requestBody, continueRunId } : requestBody,
		}),
	);
	return { status: "sent" };
};
