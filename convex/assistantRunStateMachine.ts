import type { ChatInterruptReason } from "@workspace/ai/chat-message-metadata";
import type { WithoutSystemFields } from "convex/server";
import type { Infer } from "convex/values";
import { ConvexError } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx } from "./_generated/server";
import { deleteQueuedMessage } from "./assistantQueuedMessageAttachments";
import {
	pauseQueuedForChatInternal,
	releaseClaimedForRunInternal,
} from "./assistantQueuedMessageStateMachine";
import { deleteAssistantRunActivity } from "./assistantRunActivity";
import {
	appendAssistantRunEvent,
	deleteRunEventsBatch,
} from "./assistantRunEvents";
import {
	getStoppedRunInterruptReason,
	preserveInterruptedAssistantMessage,
} from "./assistantRunInterruptedMessage";
import { deleteAssistantRunJob } from "./assistantRunJobState";
import { getActiveRunForChat } from "./assistantRunLifecycle";
import type {
	AssistantRunPendingDecision,
	assistantRunProducerValidator,
	HumanDecisionResolution,
	reasoningEffortValidator,
	serviceTierValidator,
	stopReasonValidator,
} from "./assistantRunModel";
import { deleteAssistantRunSteerInputsForRun } from "./assistantRunSteerInputState";
import { releaseActiveStreamContent } from "./assistantRunStreamState";
import { syncAutomationRunFromAssistant } from "./automationRunStateMachine";
import { releaseChatContent } from "./chatContentStorage";
import { markUnreadAssistantCompletion } from "./chatUnreadState";

type AssistantRunProducer = Infer<typeof assistantRunProducerValidator>;
type ReasoningEffort = Infer<typeof reasoningEffortValidator>;
type ServiceTier = Infer<typeof serviceTierValidator>;
type StopReason = Infer<typeof stopReasonValidator>;
type AssistantRunPatch = Partial<WithoutSystemFields<Doc<"assistantRuns">>>;

type AppendedUserMessage = {
	messageId: string;
	queuedMessageId?: Id<"assistantQueuedMessages">;
};

type AssistantRunTransition =
	| { type: "start_assistant_message"; assistantMessageId: string }
	| {
			type: "wait_for_user";
			pendingDecision: AssistantRunPendingDecision;
			phase?: string;
	  }
	| {
			type: "resolve_user_decision";
			assistantMessageId: string;
			resolution: HumanDecisionResolution;
	  }
	| { type: "append_user_messages"; messages: AppendedUserMessage[] }
	| { type: "complete" }
	| { type: "fail"; errorText?: string }
	| { type: "request_stop"; stopReason?: StopReason }
	| { type: "finish_stop" }
	| { type: "supersede" }
	| { type: "expire" };

const ASSISTANT_RUN_RUNTIME_DELETE_BATCH_SIZE = 100;
const EXPIRED_RUN_ERROR =
	"Assistant run expired after its stream producer stopped.";

export const cleanupAssistantRunToolExecutions = async (
	ctx: MutationCtx,
	runId: Id<"assistantRuns">,
) => {
	const toolExecutionIds: Array<Id<"assistantRunToolExecutions">> = [];
	for await (const toolExecution of ctx.db
		.query("assistantRunToolExecutions")
		.withIndex("by_runId", (q) => q.eq("runId", runId))) {
		await releaseChatContent(ctx, toolExecution.contentId);
		toolExecutionIds.push(toolExecution._id);
	}

	await Promise.all(
		toolExecutionIds.map((toolExecutionId) => ctx.db.delete(toolExecutionId)),
	);
};

export const cleanupAssistantRunSnapshots = async (
	ctx: MutationCtx,
	runId: Id<"assistantRuns">,
) => {
	const streamIds: Array<Id<"chatActiveStreams">> = [];
	for await (const stream of ctx.db
		.query("chatActiveStreams")
		.withIndex("by_runId", (q) => q.eq("runId", runId))) {
		await releaseActiveStreamContent(ctx, stream);
		streamIds.push(stream._id);
	}

	const toolCallIds: Array<Id<"chatToolCalls">> = [];
	for await (const toolCall of ctx.db
		.query("chatToolCalls")
		.withIndex("by_runId", (q) => q.eq("runId", runId))) {
		await releaseChatContent(ctx, toolCall.contentId);
		toolCallIds.push(toolCall._id);
	}
	await Promise.all([
		...streamIds.map((streamId) => ctx.db.delete(streamId)),
		...toolCallIds.map((toolCallId) => ctx.db.delete(toolCallId)),
		cleanupAssistantRunToolExecutions(ctx, runId),
		deleteAssistantRunActivity(ctx, runId),
	]);
};

/** Deletes the run-scoped runtime rows a run no longer needs once it settles. */
const cleanupRunRuntime = async (
	ctx: MutationCtx,
	runId: Id<"assistantRuns">,
) => {
	await cleanupAssistantRunSnapshots(ctx, runId);
	await Promise.all([
		deleteAssistantRunJob(ctx, runId),
		deleteAssistantRunSteerInputsForRun(ctx, runId),
	]);
};

const requireCurrentAssistantMessageId = (
	run: Doc<"assistantRuns">,
	assistantMessageId: string,
) => {
	if (assistantMessageId !== run.assistantMessageId) {
		return invalidTransition(
			"Assistant message id must stay the same when resuming a web message.",
		);
	}
};

const invalidTransition = (message: string): never => {
	throw new ConvexError({
		code: "INVALID_ASSISTANT_RUN_TRANSITION",
		message,
	});
};

const requireRotatedAssistantMessageId = (
	run: Doc<"assistantRuns">,
	assistantMessageId: string,
) => {
	if (!assistantMessageId.trim()) {
		return invalidTransition("Assistant message id cannot be empty.");
	}
	if (assistantMessageId === run.assistantMessageId) {
		return invalidTransition(
			"Assistant message id must change when starting a new generation.",
		);
	}
};

const patchRun = async (
	ctx: MutationCtx,
	run: Doc<"assistantRuns">,
	patch: AssistantRunPatch,
): Promise<Doc<"assistantRuns">> => {
	await ctx.db.patch(run._id, patch);
	return { ...run, ...patch };
};

const requireStopReason = (run: Doc<"assistantRuns">) => {
	if (!run.stopReason) {
		throw new ConvexError({
			code: "ASSISTANT_RUN_INVARIANT_VIOLATION",
			message: "Stopping assistant run has no stop reason.",
		});
	}
	return run.stopReason;
};

type UnsuccessfulRunEnding =
	| { status: "failed"; errorText: string | undefined }
	| { status: "stopped"; stopReason: StopReason };

/**
 * Ends the chat's active run without success: keeps any interrupted reply,
 * records the outcome, releases the runtime, and pauses the chat's queue.
 */
const endRunUnsuccessfully = async (
	ctx: MutationCtx,
	run: Doc<"assistantRuns">,
	ending: UnsuccessfulRunEnding,
	interruptReason: ChatInterruptReason | null,
) => {
	if (interruptReason) {
		await preserveInterruptedAssistantMessage(ctx, run, interruptReason);
	}
	const now = Date.now();
	const endedRun = await patchRun(ctx, run, {
		errorText: undefined,
		...ending,
		pendingDecision: undefined,
		updatedAt: now,
		finishedAt: now,
	});
	await appendAssistantRunEvent(
		ctx,
		run,
		ending.status === "failed"
			? { type: "run.failed", errorText: ending.errorText }
			: { type: "run.stopped", stopReason: ending.stopReason },
	);
	await cleanupRunRuntime(ctx, run._id);
	await pauseQueuedForChatInternal(
		ctx,
		run.chatId,
		ending.status === "failed" ? "failed" : "interrupted",
	);
	// No workflow may remain to report this ending (a run waiting on the user
	// has none), so a linked automation run settles in the same transaction.
	await syncAutomationRunFromAssistant(ctx, run._id);
	return endedRun;
};

export const createAssistantRun = async (
	ctx: MutationCtx,
	args: {
		ownerTokenIdentifier: string;
		workspaceId: Id<"workspaces">;
		chatId: Id<"chats">;
		assistantMessageId: string;
		producer: AssistantRunProducer;
		localCapabilitySession: Doc<"assistantRuns">["localCapabilitySession"];
		model: string;
		reasoningEffort?: ReasoningEffort;
		serviceTier: ServiceTier;
	},
) => {
	const now = Date.now();
	const runId = await ctx.db.insert("assistantRuns", {
		...args,
		status: "running",
		phase: undefined,
		pendingDecision: undefined,
		stopReason: undefined,
		errorText: undefined,
		startedAt: now,
		updatedAt: now,
		finishedAt: undefined,
	});
	const run = await ctx.db.get(runId);
	if (!run) {
		throw new Error("Inserted assistant run is missing.");
	}

	await appendAssistantRunEvent(ctx, run, {
		type: "run.started",
		assistantMessageId: run.assistantMessageId,
		model: run.model,
		reasoningEffort: run.reasoningEffort,
		serviceTier: run.serviceTier,
	});

	return run;
};

export const transitionAssistantRun = async (
	ctx: MutationCtx,
	run: Doc<"assistantRuns">,
	transition: AssistantRunTransition,
) => {
	const now = Date.now();

	switch (transition.type) {
		case "start_assistant_message":
			if (run.status !== "running") {
				return invalidTransition(
					"Assistant run cannot start a message while it is not running.",
				);
			}
			requireRotatedAssistantMessageId(run, transition.assistantMessageId);
			return await patchRun(ctx, run, {
				assistantMessageId: transition.assistantMessageId,
				updatedAt: now,
			});

		case "wait_for_user": {
			if (run.status === "stopping") {
				return run;
			}
			if (
				run.status === "completed" ||
				run.status === "stopped" ||
				run.status === "failed"
			) {
				await cleanupRunRuntime(ctx, run._id);
				return run;
			}
			if (run.status !== "running") {
				return invalidTransition(
					"Assistant run cannot wait for a user decision.",
				);
			}

			const savedRun = await patchRun(ctx, run, {
				status: "waiting_for_user",
				pendingDecision: transition.pendingDecision,
				phase: transition.phase,
				errorText: undefined,
				updatedAt: now,
			});
			await appendAssistantRunEvent(ctx, run, {
				type: "input.requested",
				decision: transition.pendingDecision,
			});
			return savedRun;
		}

		case "resolve_user_decision":
			if (run.status !== "waiting_for_user") {
				return invalidTransition(
					"Assistant run cannot resume from a user decision.",
				);
			}
			if (run.pendingDecision?.type !== transition.resolution.type) {
				return invalidTransition(
					"Assistant run resolution does not match its pending decision.",
				);
			}
			if (
				transition.resolution.type === "tool_approval" &&
				run.pendingDecision.toolCallId !== transition.resolution.toolCallId
			) {
				return invalidTransition(
					"Tool approval resolution does not match its pending tool call.",
				);
			}
			// A web continuation resumes the stored assistant message, so it keeps
			// its id; a Convex continuation starts a new generation message.
			if (run.producer === "web") {
				requireCurrentAssistantMessageId(run, transition.assistantMessageId);
			} else {
				requireRotatedAssistantMessageId(run, transition.assistantMessageId);
			}
			await appendAssistantRunEvent(ctx, run, {
				type: "input.resolved",
				resolution: transition.resolution,
			});
			return await patchRun(ctx, run, {
				assistantMessageId: transition.assistantMessageId,
				status: "running",
				pendingDecision: undefined,
				phase: undefined,
				updatedAt: now,
			});

		case "append_user_messages":
			if (run.status !== "running") {
				return invalidTransition(
					"Assistant run cannot accept steered user input.",
				);
			}
			for (const message of transition.messages) {
				if (message.queuedMessageId) {
					await appendAssistantRunEvent(ctx, run, {
						type: "turn.steer.accepted",
						queuedMessageId: message.queuedMessageId,
						messageId: message.messageId,
					});
				}
				await appendAssistantRunEvent(ctx, run, {
					type: "user.message.appended",
					messageId: message.messageId,
				});
			}
			return run;

		case "complete": {
			if (run.status !== "running") {
				return invalidTransition("Assistant run cannot be completed.");
			}
			const completedRun = await patchRun(ctx, run, {
				status: "completed",
				errorText: undefined,
				stopReason: undefined,
				pendingDecision: undefined,
				updatedAt: now,
				finishedAt: now,
			});
			await markUnreadAssistantCompletion(ctx, run, now);
			await appendAssistantRunEvent(ctx, run, { type: "run.completed" });
			await cleanupRunRuntime(ctx, run._id);
			await releaseClaimedForRunInternal(ctx, run._id);
			return completedRun;
		}

		case "fail":
			if (run.status === "failed") {
				await cleanupRunRuntime(ctx, run._id);
				return run;
			}
			if (
				run.status !== "running" &&
				run.status !== "waiting_for_user" &&
				run.status !== "stopping"
			) {
				return invalidTransition("Assistant run cannot be failed.");
			}
			return await endRunUnsuccessfully(
				ctx,
				run,
				{ status: "failed", errorText: transition.errorText },
				"failed",
			);

		case "request_stop":
			if (run.status === "stopping") {
				return run;
			}
			if (run.status !== "running" && run.status !== "waiting_for_user") {
				return invalidTransition("Assistant run cannot be stopped.");
			}
			return await patchRun(ctx, run, {
				status: "stopping",
				stopReason: transition.stopReason ?? "user_requested",
				pendingDecision: undefined,
				updatedAt: now,
			});

		case "finish_stop":
			if (
				run.status === "stopped" ||
				run.status === "completed" ||
				run.status === "failed"
			) {
				await cleanupRunRuntime(ctx, run._id);
				return run;
			}
			if (run.status !== "stopping") {
				return invalidTransition("Assistant run stop has not been requested.");
			}
			return await endRunUnsuccessfully(
				ctx,
				run,
				{ status: "stopped", stopReason: requireStopReason(run) },
				getStoppedRunInterruptReason(run),
			);

		case "supersede":
			if (
				run.status !== "running" &&
				run.status !== "waiting_for_user" &&
				run.status !== "stopping"
			) {
				return invalidTransition("Assistant run cannot be superseded.");
			}
			return await endRunUnsuccessfully(
				ctx,
				run,
				{ status: "stopped", stopReason: "superseded" },
				null,
			);

		case "expire":
			if (run.status === "stopping") {
				return await endRunUnsuccessfully(
					ctx,
					run,
					{ status: "stopped", stopReason: requireStopReason(run) },
					"expired",
				);
			}
			if (run.status !== "running") {
				return invalidTransition("Assistant run cannot expire.");
			}
			return await endRunUnsuccessfully(
				ctx,
				run,
				{ status: "failed", errorText: EXPIRED_RUN_ERROR },
				"expired",
			);
	}
};

/** Supersedes the chat's active run so a new run or history rewrite owns it. */
export const supersedeActiveRunForChat = async (
	ctx: MutationCtx,
	chatId: Id<"chats">,
) => {
	const activeRun = await getActiveRunForChat(ctx, chatId);
	if (activeRun) {
		await transitionAssistantRun(ctx, activeRun, { type: "supersede" });
	}
};
const deleteQueuedMessagesBatch = async (
	ctx: MutationCtx,
	runId: Id<"assistantRuns">,
) => {
	const statuses = ["queued", "paused", "claimed", "editing"] as const;
	const batches = await Promise.all(
		statuses.map((status) =>
			ctx.db
				.query("assistantQueuedMessages")
				.withIndex("by_runId_and_status", (q) =>
					q.eq("runId", runId).eq("status", status),
				)
				.take(ASSISTANT_RUN_RUNTIME_DELETE_BATCH_SIZE),
		),
	);
	const messages = batches.flat();

	await Promise.all(
		messages.map((message) => deleteQueuedMessage(ctx, message._id)),
	);

	return batches.some(
		(batch) => batch.length === ASSISTANT_RUN_RUNTIME_DELETE_BATCH_SIZE,
	);
};

export const deleteAssistantRunRuntimeBatch = async (
	ctx: MutationCtx,
	runId: Id<"assistantRuns">,
) => {
	const [eventsHaveMore, queuedMessagesHaveMore] = await Promise.all([
		deleteRunEventsBatch(ctx, runId, ASSISTANT_RUN_RUNTIME_DELETE_BATCH_SIZE),
		deleteQueuedMessagesBatch(ctx, runId),
	]);

	await cleanupRunRuntime(ctx, runId);

	return eventsHaveMore || queuedMessagesHaveMore;
};
