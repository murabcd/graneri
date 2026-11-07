import { parseUiMessagePartsJson } from "@workspace/ai/ui-message-codec";
import type { Infer } from "convex/values";
import { ConvexError, v } from "convex/values";
import { z } from "zod";
import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import { mutation } from "./_generated/server";
import { appendAssistantRunEvent } from "./assistantRunEvents";
import { getOwnedActiveChatById } from "./assistantRunLifecycle";
import { getActiveStreamRowForRun } from "./assistantRunStreamState";
import {
	type chatToolContentValidator,
	readChatToolContent,
	writeChatToolContent,
} from "./chatToolContent";
import { createResourceAccess } from "./domain";

const { requireTokenIdentifier } = createResourceAccess("chatToolCalls");

const chatToolCallStatusValidator = v.union(
	v.literal("pending"),
	v.literal("completed"),
	v.literal("failed"),
	v.literal("denied"),
);

const chatToolCallValidator = v.object({
	_id: v.id("chatToolCalls"),
	_creationTime: v.number(),
	runId: v.id("assistantRuns"),
	chatId: v.id("chats"),
	toolCallId: v.string(),
	toolName: v.string(),
	status: chatToolCallStatusValidator,
	inputJson: v.optional(v.string()),
	outputJson: v.optional(v.string()),
	errorText: v.optional(v.string()),
	createdAt: v.number(),
	updatedAt: v.number(),
});

const getToolCallByRunIdAndToolCallId = async (
	ctx: QueryCtx | MutationCtx,
	runId: Id<"assistantRuns">,
	toolCallId: string,
) =>
	await ctx.db
		.query("chatToolCalls")
		.withIndex("by_runId_and_toolCallId", (q) =>
			q.eq("runId", runId).eq("toolCallId", toolCallId),
		)
		.unique();

const toolSnapshotStateSchema = z.enum([
	"input-streaming",
	"input-available",
	"approval-requested",
	"approval-responded",
	"output-available",
	"output-error",
	"output-denied",
]);
const toolPayloadSchema = z.json();

const toolSnapshotPartSchema = z.object({
	errorText: z.string().optional(),
	input: toolPayloadSchema.optional(),
	output: toolPayloadSchema.optional(),
	state: toolSnapshotStateSchema,
	toolCallId: z.string().min(1),
	toolName: z.string().optional(),
	type: z.string(),
});

const getNonEmptyString = (value: string | undefined) => value || null;

const getSnapshotToolName = (part: z.infer<typeof toolSnapshotPartSchema>) => {
	if (part.type === "dynamic-tool") {
		return getNonEmptyString(part.toolName);
	}
	return part.type.startsWith("tool-")
		? getNonEmptyString(part.type.slice("tool-".length))
		: null;
};

const getSnapshotToolStatus = (
	state: z.infer<typeof toolSnapshotStateSchema>,
) => {
	switch (state) {
		case "input-streaming":
		case "input-available":
		case "approval-requested":
		case "approval-responded":
			return "pending" as const;
		case "output-available":
			return "completed" as const;
		case "output-error":
			return "failed" as const;
		case "output-denied":
			return "denied" as const;
	}
};

const stringifyPayload = (
	value: z.infer<typeof toolPayloadSchema> | undefined,
) => (value === undefined ? undefined : JSON.stringify(value));

type ToolCallInput = Pick<
	Doc<"chatToolCalls">,
	"toolCallId" | "toolName" | "status"
> &
	Infer<typeof chatToolContentValidator> & { errorText?: string };

const saveToolCall = async (
	ctx: MutationCtx,
	run: Doc<"assistantRuns">,
	data: ToolCallInput,
	existing: Doc<"chatToolCalls"> | null,
) => {
	const now = Date.now();
	const { inputJson, outputJson, ...metadata } = data;
	const contentId = await writeChatToolContent(
		ctx,
		{ inputJson, outputJson },
		existing?.contentId,
	);
	const stored = {
		...metadata,
		contentId,
		runId: run._id,
		chatId: run.chatId,
		createdAt: existing?.createdAt ?? now,
		updatedAt: now,
	};
	const id = existing?._id ?? (await ctx.db.insert("chatToolCalls", stored));
	if (existing) await ctx.db.replace(existing._id, stored);
	return { id, contentId };
};

/**
 * The single tool-call lifecycle transition shared by run snapshots and the
 * active-stream client. A call is created pending (emitting `tool.started`
 * once), may refresh its input while pending, and ends exactly once in a
 * terminal status (emitting `tool.completed` once). Terminal calls are final:
 * later starts or endings, including retried ones, leave them unchanged.
 */
const recordToolCall = async (
	ctx: MutationCtx,
	run: Doc<"assistantRuns">,
	data: ToolCallInput,
	existing: Doc<"chatToolCalls"> | null,
) => {
	if (existing && existing.status !== "pending") {
		return existing._id;
	}
	const previous = existing
		? await readChatToolContent(ctx, existing.contentId)
		: null;
	if (
		existing?.status === data.status &&
		(data.inputJson === undefined || data.inputJson === previous?.inputJson)
	) {
		return existing._id;
	}
	const saved = await saveToolCall(
		ctx,
		run,
		{ ...data, inputJson: data.inputJson ?? previous?.inputJson },
		existing,
	);
	if (!existing) {
		await appendAssistantRunEvent(ctx, run, {
			type: "tool.started",
			toolCallId: data.toolCallId,
			toolName: data.toolName,
			contentId: saved.contentId,
		});
	}
	if (data.status !== "pending") {
		await appendAssistantRunEvent(ctx, run, {
			type: "tool.completed",
			toolCallId: data.toolCallId,
			status: data.status,
			contentId: saved.contentId,
			errorText: data.errorText,
		});
	}
	return saved.id;
};

export const syncAssistantRunToolCalls = async (
	ctx: MutationCtx,
	run: Doc<"assistantRuns">,
	partsJson: string,
) => {
	for (const value of parseUiMessagePartsJson(partsJson)) {
		const result = toolSnapshotPartSchema.safeParse(value);
		if (!result.success) continue;
		const part = result.data;
		const toolName = getSnapshotToolName(part);
		if (!toolName) continue;
		await recordToolCall(
			ctx,
			run,
			{
				toolCallId: part.toolCallId,
				toolName,
				status: getSnapshotToolStatus(part.state),
				inputJson: stringifyPayload(part.input),
				outputJson: stringifyPayload(part.output),
				errorText: getNonEmptyString(part.errorText) ?? undefined,
			},
			await getToolCallByRunIdAndToolCallId(ctx, run._id, part.toolCallId),
		);
	}
};

const requireOwnedActiveStream = async (
	ctx: QueryCtx | MutationCtx,
	args: {
		workspaceId: Id<"workspaces">;
		chatId: string;
		runId: Id<"assistantRuns">;
		assistantMessageId: string;
	},
) => {
	const ownerTokenIdentifier = await requireTokenIdentifier(ctx);
	const chat = await getOwnedActiveChatById(
		ctx,
		ownerTokenIdentifier,
		args.workspaceId,
		args.chatId,
	);

	if (!chat) {
		throw new ConvexError({
			code: "CHAT_NOT_FOUND",
			message: "Chat not found.",
		});
	}

	const run = await ctx.db.get(args.runId);
	if (
		!run ||
		run.ownerTokenIdentifier !== ownerTokenIdentifier ||
		run.chatId !== chat._id ||
		run.workspaceId !== args.workspaceId ||
		run.status !== "running"
	) {
		throw new ConvexError({
			code: "ACTIVE_STREAM_NOT_FOUND",
			message: "Active chat stream not found.",
		});
	}

	const stream = await getActiveStreamRowForRun(ctx, args.runId);

	if (
		!stream ||
		stream.chatId !== chat._id ||
		stream.assistantMessageId !== args.assistantMessageId ||
		run.assistantMessageId !== args.assistantMessageId
	) {
		throw new ConvexError({
			code: "ACTIVE_STREAM_NOT_FOUND",
			message: "Active chat stream not found.",
		});
	}

	return { chat, run };
};

export const startActiveStreamToolCall = mutation({
	args: {
		workspaceId: v.id("workspaces"),
		chatId: v.string(),
		runId: v.id("assistantRuns"),
		assistantMessageId: v.string(),
		toolCallId: v.string(),
		toolName: v.string(),
		inputJson: v.optional(v.string()),
	},
	returns: chatToolCallValidator,
	handler: async (ctx, args) => {
		const { run } = await requireOwnedActiveStream(ctx, args);
		const toolCallId = await recordToolCall(
			ctx,
			run,
			{
				toolCallId: args.toolCallId,
				toolName: args.toolName,
				status: "pending",
				inputJson: args.inputJson,
			},
			await getToolCallByRunIdAndToolCallId(ctx, run._id, args.toolCallId),
		);
		return await requireToolCall(ctx, toolCallId);
	},
});

export const finishActiveStreamToolCall = mutation({
	args: {
		workspaceId: v.id("workspaces"),
		chatId: v.string(),
		runId: v.id("assistantRuns"),
		assistantMessageId: v.string(),
		toolCallId: v.string(),
		status: v.union(
			v.literal("completed"),
			v.literal("failed"),
			v.literal("denied"),
		),
		outputJson: v.optional(v.string()),
		errorText: v.optional(v.string()),
	},
	returns: chatToolCallValidator,
	handler: async (ctx, args) => {
		const { run } = await requireOwnedActiveStream(ctx, args);
		const toolCall = await getToolCallByRunIdAndToolCallId(
			ctx,
			run._id,
			args.toolCallId,
		);

		if (!toolCall) {
			throw new ConvexError({
				code: "TOOL_CALL_NOT_FOUND",
				message: "Chat tool call not found.",
			});
		}

		await recordToolCall(
			ctx,
			run,
			{
				toolCallId: args.toolCallId,
				toolName: toolCall.toolName,
				status: args.status,
				outputJson: args.outputJson,
				errorText: args.errorText,
			},
			toolCall,
		);

		return await requireToolCall(ctx, toolCall._id);
	},
});

const requireToolCall = async (
	ctx: MutationCtx,
	toolCallId: Id<"chatToolCalls">,
) => {
	const toolCall = await ctx.db.get(toolCallId);

	if (!toolCall) {
		throw new ConvexError({
			code: "TOOL_CALL_SAVE_FAILED",
			message: "Failed to save chat tool call.",
		});
	}

	const { contentId, ...metadata } = toolCall;
	return { ...metadata, ...(await readChatToolContent(ctx, contentId)) };
};
