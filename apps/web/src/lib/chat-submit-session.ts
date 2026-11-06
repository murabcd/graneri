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
import type { ChatSendOutcome } from "@/lib/chat-send";
import type { FollowUpBehavior } from "@/lib/follow-up-behavior";
import { logError } from "@/lib/logger";
import type { Id } from "../../../../convex/_generated/dataModel";

type SubmitChatTurnMessage = {
	files?: FileUIPart[];
	messageId: string;
	metadata?: ChatMessageMetadata;
	text: string;
};

// Where a turn's message comes from: a new message, an edit of a saved one,
// or a stored submission sent again under its own id, whose message is
// already shown.
export type ChatTurnOrigin =
	| { kind: "new" }
	| { kind: "edit"; messageId: string }
	| { kind: "resubmit"; messageId: string };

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

// How admission let a turn through: sent directly, or offered to the current
// run first. `beginDirectSubmission` marks it sent when it dispatches, and
// `abandonDirectSubmission` unmarks it when the server never confirmed it, so
// later turns do not wait on a run it never started;
// `completeQueuedAdmission` releases the next turn once it is queued.
export type ChatTurnAdmission =
	| { status: "canceled" }
	| AdmittedTurn<"direct">
	| AdmittedTurn<"current_run">;

export type AdmittedTurn<Status extends "current_run" | "direct"> = {
	abandonDirectSubmission: () => void;
	beginDirectSubmission: () => void;
	completeQueuedAdmission: () => void;
	status: Status;
};

export type SendChatTurn = (
	message: SubmitChatTurnMessage,
	options: { body: TurnRequestBody & ChatRequestContext },
) => Promise<ChatSendOutcome>;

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

export const submitChatTurn = async ({
	admitQueuedMessage,
	attachedFiles,
	buildRequestBody,
	chatId,
	currentRunAdmission,
	activeRun,
	enqueueQueuedMessage,
	enqueueStoppedFollowUp,
	followUpBehaviorOverride,
	keepUnsentTurn,
	metadata,
	onOptimisticMessage,
	onRequestPrepared,
	onQueuedMessageSaved,
	origin,
	sendMessage,
	signal,
	text,
	workspaceId,
}: {
	admitQueuedMessage: AdmitQueuedChatTurn;
	attachedFiles: ChatAttachment[];
	buildRequestBody: () => Promise<TurnRequestBody>;
	chatId: string;
	currentRunAdmission: ChatTurnAdmission;
	activeRun: Pick<AttachableAssistantRun, "_id"> | null;
	enqueueQueuedMessage: EnqueueQueuedChatTurn;
	enqueueStoppedFollowUp: EnqueueStoppedChatTurn;
	followUpBehaviorOverride?: FollowUpBehavior;
	// Keeps a turn durably without sending it; Retry sends it later.
	keepUnsentTurn: (...args: Parameters<SendChatTurn>) => void;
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
	origin: ChatTurnOrigin;
	sendMessage: SendChatTurn;
	signal: AbortSignal;
	text: string;
	workspaceId: Id<"workspaces"> | null;
}): Promise<SubmitChatTurnResult> => {
	if (currentRunAdmission.status === "canceled") {
		return { status: "canceled" };
	}
	const readyFiles = getReadyFileParts(attachedFiles);
	const filePayload = readyFiles.length > 0 ? { files: readyFiles } : {};
	// A new message offered to a run is queued under a fresh queue id; an edit
	// or a resubmission keeps its own id.
	const queuedMessageId =
		origin.kind !== "new"
			? origin.messageId
			: activeRun || currentRunAdmission.status === "current_run"
				? createQueuedUserMessageId()
				: undefined;

	const requestBody = await buildRequestBody();
	const queuedMessageInput = () =>
		toQueuedUserMessageInput({
			files: readyFiles,
			messageId: queuedMessageId,
			metadata,
			requestBody,
			text,
		});
	// Stop was pressed before this turn was sent: it is neither sent nor lost.
	// It waits paused behind the run Stop stopped; with no such run to wait
	// behind (none was stopped, or a newer run started) it is kept unsent,
	// with Retry. An edit returns to the composer.
	const keepStoppedTurn = async (): Promise<SubmitChatTurnResult> => {
		const fence = signal.reason;
		if (!(fence instanceof ChatStopFence) || origin.kind === "edit") {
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
		currentRunAdmission.completeQueuedAdmission();
		if (queued) return { status: "queued" };
		keepUnsentTurn(
			{ messageId: message.messageId, metadata, text, ...filePayload },
			{ body: requestBody },
		);
		return { status: "unsent" };
	};
	if (signal.aborted) return keepStoppedTurn();
	onRequestPrepared({
		localCapabilitySession: requestBody.localCapabilitySession,
		requestBody,
	});

	const completeQueuedSubmission = async (
		queuedMessage: QueuedFollowUpMessage,
	): Promise<SubmitChatTurnResult> => {
		currentRunAdmission.completeQueuedAdmission();
		if (!signal.aborted && origin.kind !== "edit" && onQueuedMessageSaved) {
			await onQueuedMessageSaved({
				followUpBehaviorOverride,
				queuedMessage,
			});
		}
		return { status: "queued" };
	};

	if (activeRun && workspaceId) {
		try {
			const queuedMessage = await enqueueQueuedMessage({
				workspaceId,
				chatId,
				runId: activeRun._id,
				message: queuedMessageInput(),
			});
			return await completeQueuedSubmission(queuedMessage);
		} catch (error) {
			if (!isAssistantRunNoLongerActiveError(error)) {
				throw error;
			}
		}
	}

	if (signal.aborted) return keepStoppedTurn();
	// Offered to the current run when there was no known run to queue behind,
	// or the known one ended first.
	if (currentRunAdmission.status === "current_run" && workspaceId) {
		const admission = await admitQueuedMessage({
			workspaceId,
			chatId,
			message: queuedMessageInput(),
		});
		if (admission.status === "queued") {
			return completeQueuedSubmission(admission.queuedMessage);
		}
	}

	if (signal.aborted) return keepStoppedTurn();
	const messageId =
		origin.kind === "new" ? crypto.randomUUID() : origin.messageId;
	if (origin.kind === "new") {
		onOptimisticMessage(
			createChatUserMessage({
				files: readyFiles,
				id: messageId,
				metadata,
				text,
			}),
		);
	}

	// Marks the turn as sent only now that it dispatches.
	currentRunAdmission.beginDirectSubmission();
	const outcome = await sendMessage(
		{ messageId, text, metadata, ...filePayload },
		{ body: requestBody },
	);
	if (outcome === "unconfirmed") {
		currentRunAdmission.abandonDirectSubmission();
		return { status: "unsent" };
	}
	return { status: "sent" };
};
