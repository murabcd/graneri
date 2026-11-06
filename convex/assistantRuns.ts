import { parseLocalCapabilitySession } from "@workspace/ai/local-capability-session";
import { isLocalFolderToolName } from "@workspace/ai/local-folder-tool-contract";
import { ConvexError, v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import {
	internalMutation,
	internalQuery,
	mutation,
	query,
} from "./_generated/server";
import {
	commitAssistantRunGenerationBoundary,
	generationBoundaryAcceptanceValidator,
} from "./assistantRunGenerationBoundaryState";
import { getStoppedRunInterruptReason } from "./assistantRunInterruptedMessage";
import {
	duplicateActiveRunsError,
	getActiveRunForChat,
	getOwnedActiveChatById,
	nonTerminalRunStatuses,
	requireOwnedActiveChatAndRun,
	requireOwnedRun,
} from "./assistantRunLifecycle";
import {
	assistantRunExecutionIdentityValidator,
	assistantRunValidator,
	localCapabilitySessionValidator,
	pendingDecisionValidator,
	reasoningEffortValidator,
	serviceTierValidator,
	stopReasonValidator,
} from "./assistantRunModel";
import {
	createAssistantRun,
	deleteAssistantRunRuntimeBatch,
	supersedeActiveRunForChat,
	transitionAssistantRun,
} from "./assistantRunStateMachine";
import { loadPendingAssistantRunSteerMessages } from "./assistantRunSteerInputState";
import { requireAssistantRunUserQuestion } from "./assistantRunUserQuestions";
import {
	chatMessageInputValidator,
	chatMessageValidator,
	saveMessageForOwnerInternal,
} from "./chats";
import { readChatToolContent } from "./chatToolContent";
import { createResourceAccess, requireOwnedWorkspace } from "./domain";
import { requireAssistantRunToolApproval } from "./toolApproval";

const { requireTokenIdentifier } = createResourceAccess("assistantRuns");

const expirableRunStatuses = ["running", "stopping"] as const;
const ASSISTANT_RUN_EXPIRATION_MS = 20 * 60 * 1000;
const ASSISTANT_RUN_CLEANUP_BATCH_SIZE = 8;

const getNonTerminalRunsForWorkspace = async (
	ctx: QueryCtx,
	workspaceId: Id<"workspaces">,
) => {
	const runsByStatus = await Promise.all(
		nonTerminalRunStatuses.map((status) =>
			ctx.db
				.query("assistantRuns")
				.withIndex("by_workspaceId_and_status", (q) =>
					q.eq("workspaceId", workspaceId).eq("status", status),
				)
				.collect(),
		),
	);

	return runsByStatus.flat();
};

const getActiveStreamUpdatedAt = async (
	ctx: MutationCtx,
	runId: Id<"assistantRuns">,
) => {
	const stream = await ctx.db
		.query("chatActiveStreams")
		.withIndex("by_runId", (q) => q.eq("runId", runId))
		.unique();

	return stream?.updatedAt ?? null;
};

const requireCurrentAssistantGeneration = (
	run: Doc<"assistantRuns">,
	assistantMessageId: string,
) => {
	if (run.assistantMessageId !== assistantMessageId) {
		throw new ConvexError({
			code: "INVALID_ASSISTANT_RUN_TRANSITION",
			message: "Assistant run generation is no longer active.",
		});
	}
};

export const startAssistantRunForOwner = async (
	ctx: MutationCtx,
	args: {
		ownerTokenIdentifier: string;
		workspaceId: Id<"workspaces">;
		chatId: string;
		assistantMessageId: string;
		producer: Doc<"assistantRuns">["producer"];
		localCapabilitySession: Doc<"assistantRuns">["localCapabilitySession"];
		model: string;
		reasoningEffort?: Doc<"assistantRuns">["reasoningEffort"];
		serviceTier: Doc<"assistantRuns">["serviceTier"];
		policy: "reject" | "supersede";
	},
) => {
	const localCapabilitySession = args.localCapabilitySession
		? parseLocalCapabilitySession(args.localCapabilitySession)
		: null;
	if (args.localCapabilitySession && !localCapabilitySession) {
		throw new ConvexError({
			code: "LOCAL_CAPABILITY_SESSION_INVALID",
			message: "Local capability session is invalid.",
		});
	}
	const chat = await getOwnedActiveChatById(
		ctx,
		args.ownerTokenIdentifier,
		args.workspaceId,
		args.chatId,
	);

	if (!chat) {
		throw new ConvexError({
			code: "CHAT_NOT_FOUND",
			message: "Chat not found.",
		});
	}

	if (args.policy === "reject") {
		if (await getActiveRunForChat(ctx, chat._id)) {
			throw new ConvexError({
				code: "ASSISTANT_RUN_ACTIVE",
				message: "Chat already has an active assistant run.",
			});
		}
	} else {
		await supersedeActiveRunForChat(ctx, chat._id);
	}

	return await createAssistantRun(ctx, {
		ownerTokenIdentifier: args.ownerTokenIdentifier,
		workspaceId: args.workspaceId,
		chatId: chat._id,
		assistantMessageId: args.assistantMessageId,
		producer: args.producer,
		localCapabilitySession,
		model: args.model,
		reasoningEffort: args.reasoningEffort,
		serviceTier: args.serviceTier,
	});
};

export const startAssistantRun = mutation({
	args: {
		workspaceId: v.id("workspaces"),
		chatId: v.string(),
		assistantMessageId: v.string(),
		localCapabilitySession: v.union(localCapabilitySessionValidator, v.null()),
		model: v.string(),
		reasoningEffort: v.optional(reasoningEffortValidator),
		serviceTier: serviceTierValidator,
		policy: v.union(v.literal("reject"), v.literal("supersede")),
	},
	returns: assistantRunValidator,
	handler: async (ctx, args) => {
		const ownerTokenIdentifier = await requireTokenIdentifier(ctx);
		return await startAssistantRunForOwner(ctx, {
			ownerTokenIdentifier,
			workspaceId: args.workspaceId,
			chatId: args.chatId,
			assistantMessageId: args.assistantMessageId,
			producer: "web",
			localCapabilitySession: args.localCapabilitySession,
			model: args.model,
			reasoningEffort: args.reasoningEffort,
			serviceTier: args.serviceTier,
			policy: args.policy,
		});
	},
});

export const cleanupExpiredAssistantRuns = internalMutation({
	args: {
		scheduleContinuation: v.optional(v.boolean()),
	},
	returns: v.object({
		checked: v.number(),
		expired: v.number(),
		refreshed: v.number(),
		hasMore: v.boolean(),
	}),
	handler: async (ctx, args) => {
		const now = Date.now();
		const expiresBefore = now - ASSISTANT_RUN_EXPIRATION_MS;
		let checked = 0;
		let expired = 0;
		let refreshed = 0;
		let hasMore = false;

		for (const status of expirableRunStatuses) {
			const remainingBatchSize = ASSISTANT_RUN_CLEANUP_BATCH_SIZE - checked;
			if (remainingBatchSize <= 0) {
				hasMore = true;
				break;
			}

			const runsWithProbe = await ctx.db
				.query("assistantRuns")
				.withIndex("by_status_and_updatedAt", (q) =>
					q.eq("status", status).lt("updatedAt", expiresBefore),
				)
				.take(remainingBatchSize + 1);

			if (runsWithProbe.length > remainingBatchSize) {
				hasMore = true;
			}

			const runs = runsWithProbe.slice(0, remainingBatchSize);

			for (const run of runs) {
				checked += 1;
				const streamUpdatedAt =
					run.status === "running"
						? await getActiveStreamUpdatedAt(ctx, run._id)
						: null;

				if (streamUpdatedAt && streamUpdatedAt >= expiresBefore) {
					await ctx.db.patch(run._id, {
						updatedAt: streamUpdatedAt,
					});
					refreshed += 1;
					continue;
				}

				await transitionAssistantRun(ctx, run, { type: "expire" });
				expired += 1;
			}
		}

		if (hasMore && args.scheduleContinuation !== false) {
			await ctx.scheduler.runAfter(
				0,
				internal.assistantRuns.cleanupExpiredAssistantRuns,
				{},
			);
		}

		return { checked, expired, refreshed, hasMore };
	},
});

export const removeOrphanedRun = internalMutation({
	args: {
		runId: v.id("assistantRuns"),
	},
	returns: v.object({
		deleted: v.boolean(),
		hasMore: v.boolean(),
	}),
	handler: async (ctx, args) => {
		const run = await ctx.db.get(args.runId);

		if (!run) {
			return { deleted: false, hasMore: false };
		}

		const chat = await ctx.db.get(run.chatId);
		if (chat && !chat.isArchived) {
			return { deleted: false, hasMore: false };
		}

		const hasMore = await deleteAssistantRunRuntimeBatch(ctx, run._id);

		if (hasMore) {
			await ctx.scheduler.runAfter(
				0,
				internal.assistantRuns.removeOrphanedRun,
				{
					runId: run._id,
				},
			);
			return { deleted: false, hasMore: true };
		}

		await ctx.db.delete(run._id);
		return { deleted: true, hasMore: false };
	},
});

export const waitForUserDecision = mutation({
	args: {
		runId: v.id("assistantRuns"),
		assistantMessageId: v.string(),
		pendingDecision: pendingDecisionValidator,
		phase: v.optional(v.string()),
	},
	returns: assistantRunValidator,
	handler: async (ctx, args) => {
		const ownerTokenIdentifier = await requireTokenIdentifier(ctx);
		const run = await requireOwnedRun(ctx, ownerTokenIdentifier, args.runId);
		requireCurrentAssistantGeneration(run, args.assistantMessageId);
		if (
			run.status === "running" &&
			args.pendingDecision.type === "user_question"
		) {
			await requireAssistantRunUserQuestion(ctx, run, args.pendingDecision);
		}
		if (
			run.status === "running" &&
			args.pendingDecision.type === "tool_approval"
		) {
			await requireAssistantRunToolApproval(ctx, run, args.pendingDecision);
		}

		return await transitionAssistantRun(ctx, run, {
			type: "wait_for_user",
			pendingDecision: args.pendingDecision,
			phase: args.phase,
		});
	},
});

export const finishAssistantRun = mutation({
	args: {
		runId: v.id("assistantRuns"),
		assistantMessageId: v.string(),
	},
	returns: assistantRunValidator,
	handler: async (ctx, args) => {
		const ownerTokenIdentifier = await requireTokenIdentifier(ctx);
		const run = await requireOwnedRun(ctx, ownerTokenIdentifier, args.runId);
		requireCurrentAssistantGeneration(run, args.assistantMessageId);

		return await transitionAssistantRun(ctx, run, { type: "complete" });
	},
});

export const failAssistantRun = mutation({
	args: {
		runId: v.id("assistantRuns"),
		assistantMessageId: v.string(),
		errorText: v.optional(v.string()),
	},
	returns: assistantRunValidator,
	handler: async (ctx, args) => {
		const ownerTokenIdentifier = await requireTokenIdentifier(ctx);
		const run = await requireOwnedRun(ctx, ownerTokenIdentifier, args.runId);
		requireCurrentAssistantGeneration(run, args.assistantMessageId);

		return await transitionAssistantRun(ctx, run, {
			type: "fail",
			errorText: args.errorText,
		});
	},
});

export const requestStopAssistantRun = mutation({
	args: {
		runId: v.id("assistantRuns"),
		assistantMessageId: v.string(),
		stopReason: v.optional(stopReasonValidator),
	},
	returns: assistantRunValidator,
	handler: async (ctx, args) => {
		const ownerTokenIdentifier = await requireTokenIdentifier(ctx);
		const run = await requireOwnedRun(ctx, ownerTokenIdentifier, args.runId);
		requireCurrentAssistantGeneration(run, args.assistantMessageId);

		return await transitionAssistantRun(ctx, run, {
			type: "request_stop",
			stopReason: args.stopReason,
		});
	},
});

/**
 * Commits the stopped generation and finishes the stop in one transaction, so
 * a stopped run never exists without the reply and steering it accepted.
 */
export const finishStoppedAssistantRun = mutation({
	args: {
		workspaceId: v.id("workspaces"),
		chatId: v.string(),
		runId: v.id("assistantRuns"),
		assistantMessageId: v.string(),
		steeredGenerationBoundary: v.optional(
			v.object({
				orderedMessageIds: v.array(v.string()),
				steerAcceptances: v.array(generationBoundaryAcceptanceValidator),
				assistantMessages: v.array(chatMessageInputValidator),
			}),
		),
	},
	returns: assistantRunValidator,
	handler: async (ctx, args) => {
		const ownerTokenIdentifier = await requireTokenIdentifier(ctx);
		const { run } = await requireOwnedActiveChatAndRun(ctx, {
			ownerTokenIdentifier,
			workspaceId: args.workspaceId,
			chatId: args.chatId,
			runId: args.runId,
		});
		requireCurrentAssistantGeneration(run, args.assistantMessageId);

		const boundary = args.steeredGenerationBoundary;
		if (boundary && run.status === "stopping") {
			await commitAssistantRunGenerationBoundary(ctx, {
				run,
				orderedMessageIds: boundary.orderedMessageIds,
				steerAcceptances: boundary.steerAcceptances,
				sequenceStart: Math.max(
					1,
					Date.now() - boundary.orderedMessageIds.length,
				),
				mode: {
					type: "interrupt",
					assistantMessages: boundary.assistantMessages,
					interruptReason: getStoppedRunInterruptReason(run),
				},
				saveAssistantMessage: async (message) =>
					await saveMessageForOwnerInternal(ctx, {
						ownerTokenIdentifier,
						workspaceId: args.workspaceId,
						chatId: args.chatId,
						message,
					}),
			});
		}

		return await transitionAssistantRun(ctx, run, { type: "finish_stop" });
	},
});

// Accepted steer input that the generation has not consumed yet. A
// continuation of the same generation restores it into its next model step.
export const listPendingSteerInputs = query({
	args: {
		runId: v.id("assistantRuns"),
		assistantMessageId: v.string(),
	},
	returns: v.array(
		v.object({
			message: chatMessageValidator,
			acceptance: generationBoundaryAcceptanceValidator,
		}),
	),
	handler: async (ctx, args) => {
		const ownerTokenIdentifier = await requireTokenIdentifier(ctx);
		const run = await requireOwnedRun(ctx, ownerTokenIdentifier, args.runId);
		if (
			run.producer !== "web" ||
			run.status !== "running" ||
			run.assistantMessageId !== args.assistantMessageId
		) {
			throw new ConvexError({
				code: "INVALID_ASSISTANT_RUN_TRANSITION",
				message: "Assistant run generation is no longer active.",
			});
		}
		const { inputs, messages } = await loadPendingAssistantRunSteerMessages(
			ctx,
			{ runId: run._id, assistantMessageId: run.assistantMessageId },
		);
		return inputs.map((input, index) => ({
			message: messages[index],
			acceptance: {
				queuedMessageId: input.queuedMessageId,
				claimVersion: input.claimVersion,
				messageId: input.messageId,
			},
		}));
	},
});

export const getAttachableRun = query({
	args: {
		workspaceId: v.id("workspaces"),
		chatId: v.string(),
	},
	returns: v.union(assistantRunValidator, v.null()),
	handler: async (ctx, args) => {
		const ownerTokenIdentifier = await requireTokenIdentifier(ctx);
		const chat = await getOwnedActiveChatById(
			ctx,
			ownerTokenIdentifier,
			args.workspaceId,
			args.chatId,
		);

		if (!chat) {
			return null;
		}

		const run = await getActiveRunForChat(ctx, chat._id);

		if (!run) {
			return null;
		}

		const events = await ctx.db
			.query("assistantRunEvents")
			.withIndex("by_runId_and_eventIndex", (q) => q.eq("runId", run._id))
			.collect();
		const interruptedAssistantMessageIds = events.flatMap((event) =>
			event.event.type === "assistant.message.interrupted"
				? [event.event.assistantMessageId]
				: [],
		);
		const toolCalls = run.localCapabilitySession
			? await ctx.db
					.query("chatToolCalls")
					.withIndex("by_runId", (q) => q.eq("runId", run._id))
					.collect()
			: [];
		const pendingLocalCapabilityToolCalls = [];
		for (const toolCall of toolCalls) {
			if (
				toolCall.status !== "pending" ||
				!isLocalFolderToolName(toolCall.toolName)
			)
				continue;
			const content = await readChatToolContent(ctx, toolCall.contentId);
			if (content.inputJson)
				pendingLocalCapabilityToolCalls.push({
					inputJson: content.inputJson,
					toolCallId: toolCall.toolCallId,
					toolName: toolCall.toolName,
				});
		}

		return {
			...run,
			interruptedAssistantMessageIds,
			pendingLocalCapabilityToolCalls,
		};
	},
});

export const getActiveRunStatus = query({
	args: {
		workspaceId: v.id("workspaces"),
		chatId: v.string(),
	},
	returns: v.union(v.literal("streaming"), v.null()),
	handler: async (ctx, args) => {
		const ownerTokenIdentifier = await requireTokenIdentifier(ctx);
		const chat = await getOwnedActiveChatById(
			ctx,
			ownerTokenIdentifier,
			args.workspaceId,
			args.chatId,
		);

		if (!chat) {
			return null;
		}

		return (await getActiveRunForChat(ctx, chat._id)) ? "streaming" : null;
	},
});

export const getLatestRunError = query({
	args: { workspaceId: v.id("workspaces"), chatId: v.string() },
	returns: v.union(v.string(), v.null()),
	handler: async (ctx, args) => {
		const ownerTokenIdentifier = await requireTokenIdentifier(ctx);
		const chat = await getOwnedActiveChatById(
			ctx,
			ownerTokenIdentifier,
			args.workspaceId,
			args.chatId,
		);
		if (!chat) return null;
		const run = await ctx.db
			.query("assistantRuns")
			.withIndex("by_chatId", (q) => q.eq("chatId", chat._id))
			.order("desc")
			.first();
		if (run?.status !== "failed") return null;
		const branch = await ctx.db
			.query("chatBranches")
			.withIndex("by_chatId_and_createdAt", (q) => q.eq("chatId", chat._id))
			.order("desc")
			.first();
		if (branch && branch._creationTime > run._creationTime) return null;
		return "The response failed to finish. Please try again.";
	},
});

export const listActiveChatIds = query({
	args: {
		workspaceId: v.id("workspaces"),
	},
	returns: v.array(v.string()),
	handler: async (ctx, args) => {
		const ownerTokenIdentifier = await requireTokenIdentifier(ctx);
		await requireOwnedWorkspace(ctx, ownerTokenIdentifier, args.workspaceId);
		const runs = await getNonTerminalRunsForWorkspace(ctx, args.workspaceId);
		const chats = await Promise.all(
			runs
				.filter((run) => run.ownerTokenIdentifier === ownerTokenIdentifier)
				.map((run) => ctx.db.get(run.chatId)),
		);
		const activeChatIds = new Set<string>();
		for (const chat of chats) {
			if (!chat || chat.isArchived) {
				continue;
			}
			if (activeChatIds.has(chat.chatId)) {
				throw duplicateActiveRunsError();
			}
			activeChatIds.add(chat.chatId);
		}

		return Array.from(activeChatIds);
	},
});

export const isExecutionActive = internalQuery({
	args: assistantRunExecutionIdentityValidator.fields,
	returns: v.boolean(),
	handler: async (ctx, args) => {
		const run = await ctx.db.get(args.runId);
		return (
			run !== null &&
			run.ownerTokenIdentifier === args.ownerTokenIdentifier &&
			run.workspaceId === args.workspaceId &&
			run.status === "running" &&
			run.assistantMessageId === args.assistantMessageId
		);
	},
});
