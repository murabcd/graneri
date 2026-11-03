import {
	applyActiveStreamPartsTextAppend,
	getAppendableActiveStreamPartIndex,
} from "@workspace/ai/active-stream-parts-delta";
import { parseUiMessagePartsJson } from "@workspace/ai/ui-message-codec";
import { ConvexError } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import { appendAssistantRunEvent } from "./assistantRunEvents";
import type { ActiveStreamContent } from "./assistantRunStreamModel";
import {
	appendChatContent,
	readChatContent,
	releaseChatContent,
	writeChatContent,
} from "./chatContentStorage";
import type { ChatMessageContent } from "./chatMessageContent";

type ActiveStreamRow = Doc<"chatActiveStreams">;

/** Reassembles the latest `{text, partsJson}` from the incremental layout. */
export const readActiveStreamContent = async (
	ctx: QueryCtx | MutationCtx,
	stream: ActiveStreamRow,
): Promise<ChatMessageContent> => {
	const [text, partsJson, tail] = await Promise.all([
		readChatContent(ctx, stream.content.textId),
		readChatContent(ctx, stream.content.partsId),
		readChatContent(ctx, stream.content.partsTailId),
	]);
	if (!tail) return { text, partsJson };
	const index = stream.content.appendablePartIndex;
	if (index === undefined) {
		throw new Error("Active stream parts tail has no target part.");
	}
	return {
		text,
		partsJson: JSON.stringify(
			applyActiveStreamPartsTextAppend(
				parseUiMessagePartsJson(partsJson),
				index,
				tail,
			),
		),
	};
};

export const hydrateActiveStream = async (
	ctx: QueryCtx | MutationCtx,
	stream: ActiveStreamRow,
) => {
	const { content: _content, hasContent: _hasContent, ...metadata } = stream;
	return { ...metadata, ...(await readActiveStreamContent(ctx, stream)) };
};

/** Must share the transaction that deletes the stream row. */
export const releaseActiveStreamContent = async (
	ctx: MutationCtx,
	stream: ActiveStreamRow,
) => {
	const { textId, partsId, partsTailId } = stream.content;
	await Promise.all(
		[textId, partsId, partsTailId].map((id) => releaseChatContent(ctx, id)),
	);
};

const parseActiveStreamParts = (partsJson: string) => {
	try {
		return parseUiMessagePartsJson(partsJson);
	} catch (error) {
		const hasInvalidPartsPayload =
			error instanceof Error &&
			"code" in error &&
			error.code === "invalid_parts_shape";
		throw new ConvexError({
			code: "INVALID_ACTIVE_STREAM_PARTS",
			message: hasInvalidPartsPayload
				? "Active stream parts must be an array."
				: "Active stream parts must be valid JSON.",
		});
	}
};

export const writeActiveStreamContent = async (
	ctx: MutationCtx,
	{ text, partsJson }: ChatMessageContent,
): Promise<ActiveStreamContent> => {
	const parts = parseActiveStreamParts(partsJson);
	return {
		textId: await writeChatContent(ctx, text),
		partsId: await writeChatContent(ctx, partsJson),
		partsTailId: await writeChatContent(ctx, ""),
		appendablePartIndex: getAppendableActiveStreamPartIndex(parts),
		hasText: text.length > 0,
		hasParts: parts.length > 0,
	};
};

/**
 * Row-only lookups: use these when the caller needs ids or existence, so the
 * accumulated stream content (up to several MiB) is not loaded.
 */
export const getActiveStreamRowForChat = async (
	ctx: QueryCtx | MutationCtx,
	chatId: Id<"chats">,
) =>
	await ctx.db
		.query("chatActiveStreams")
		.withIndex("by_chatId", (q) => q.eq("chatId", chatId))
		.unique();

export const getActiveStreamRowForRun = async (
	ctx: QueryCtx | MutationCtx,
	runId: Id<"assistantRuns">,
) =>
	await ctx.db
		.query("chatActiveStreams")
		.withIndex("by_runId", (q) => q.eq("runId", runId))
		.unique();

export const getActiveStreamForChat = async (
	ctx: QueryCtx | MutationCtx,
	chatId: Id<"chats">,
) => {
	const stream = await getActiveStreamRowForChat(ctx, chatId);
	return stream ? await hydrateActiveStream(ctx, stream) : null;
};

export const getActiveStreamForRun = async (
	ctx: QueryCtx | MutationCtx,
	runId: Id<"assistantRuns">,
) => {
	const stream = await getActiveStreamRowForRun(ctx, runId);
	return stream ? await hydrateActiveStream(ctx, stream) : null;
};

const EMPTY_STREAM_CONTENT: ChatMessageContent = { text: "", partsJson: "[]" };

export const createAssistantRunStream = async (
	ctx: MutationCtx,
	run: Doc<"assistantRuns">,
	initial: ChatMessageContent = EMPTY_STREAM_CONTENT,
) => {
	if (run.status !== "running") {
		throw new ConvexError({
			code: "ASSISTANT_RUN_NOT_RUNNING",
			message: "Active stream requires a running assistant run.",
		});
	}

	if (await getActiveStreamRowForChat(ctx, run.chatId)) {
		throw new ConvexError({
			code: "ACTIVE_STREAM_EXISTS",
			message: "Chat already has an active stream snapshot.",
		});
	}

	const content = await writeActiveStreamContent(ctx, initial);
	const streamId = await ctx.db.insert("chatActiveStreams", {
		runId: run._id,
		chatId: run.chatId,
		assistantMessageId: run.assistantMessageId,
		content,
		hasContent: content.hasText || content.hasParts,
		updatedAt: Date.now(),
	});
	await appendAssistantRunEvent(ctx, run, {
		type: "assistant.message.started",
		assistantMessageId: run.assistantMessageId,
	});

	const stream = await ctx.db.get(streamId);
	if (!stream) {
		throw new ConvexError({
			code: "STREAM_SAVE_FAILED",
			message: "Failed to start chat stream.",
		});
	}

	return await hydrateActiveStream(ctx, stream);
};

const requireWritableStream = async (
	ctx: MutationCtx,
	run: Doc<"assistantRuns">,
) => {
	if (run.status !== "running") {
		throw new ConvexError({
			code: "ASSISTANT_RUN_NOT_RUNNING",
			message: "Active stream cannot be updated for a non-running run.",
		});
	}
	const stream = await getActiveStreamRowForRun(ctx, run._id);
	if (!stream || stream.chatId !== run.chatId) {
		throw new ConvexError({
			code: "ACTIVE_STREAM_NOT_FOUND",
			message: "Active stream snapshot not found.",
		});
	}
	return stream;
};

/** A parts replacement also clears the tail appended to the old snapshot. */
const replaceStreamParts = async (
	ctx: MutationCtx,
	content: ActiveStreamContent,
	partsJson: string,
	parts: unknown[],
): Promise<ActiveStreamContent> => ({
	...content,
	partsId: await writeChatContent(ctx, partsJson, content.partsId),
	partsTailId: await writeChatContent(ctx, "", content.partsTailId),
	appendablePartIndex: getAppendableActiveStreamPartIndex(parts),
	hasParts: parts.length > 0,
});

const saveStreamContent = (
	ctx: MutationCtx,
	stream: ActiveStreamRow,
	content: ActiveStreamContent,
) =>
	ctx.db.patch(stream._id, {
		content,
		hasContent: content.hasText || content.hasParts,
		updatedAt: Date.now(),
	});

/** Replaces the whole snapshot, as a producer checkpoint does. */
export const replaceAssistantRunStream = async (
	ctx: MutationCtx,
	run: Doc<"assistantRuns">,
	{ text, partsJson }: ChatMessageContent,
) => {
	const parts = parseActiveStreamParts(partsJson);
	const stream = await requireWritableStream(ctx, run);
	const content = await replaceStreamParts(
		ctx,
		stream.content,
		partsJson,
		parts,
	);
	content.textId = await writeChatContent(ctx, text, content.textId);
	content.hasText = text.length > 0;
	await saveStreamContent(ctx, stream, content);
};

/**
 * Applies one web producer flush atomically. `delta` and `partsTextAppend`
 * touch only the last chunk of their append-only payloads; `partsJson`
 * replaces the parts snapshot on a structural change.
 */
export const appendAssistantRunStream = async (
	ctx: MutationCtx,
	run: Doc<"assistantRuns">,
	args: {
		delta?: string;
		partsJson?: string;
		partsTextAppend?: { index: number; delta: string };
	},
) => {
	if (args.partsTextAppend !== undefined && args.partsJson !== undefined) {
		throw new ConvexError({
			code: "INVALID_ACTIVE_STREAM_UPDATE",
			message:
				"Active stream updates cannot append and replace parts together.",
		});
	}
	if (
		args.delta === undefined &&
		args.partsJson === undefined &&
		args.partsTextAppend === undefined
	) {
		throw new ConvexError({
			code: "INVALID_ACTIVE_STREAM_UPDATE",
			message: "Active stream updates require text or message parts.",
		});
	}
	const parts =
		args.partsJson === undefined
			? undefined
			: parseActiveStreamParts(args.partsJson);
	const stream = await requireWritableStream(ctx, run);

	let content = stream.content;
	if (args.partsJson !== undefined && parts !== undefined) {
		content = await replaceStreamParts(ctx, content, args.partsJson, parts);
	} else if (args.partsTextAppend !== undefined) {
		// The producer diffed against parts this row no longer holds.
		if (args.partsTextAppend.index !== content.appendablePartIndex) {
			throw new ConvexError({
				code: "INVALID_ACTIVE_STREAM_UPDATE",
				message: "Active stream text append does not match the saved parts.",
			});
		}
		await appendChatContent(
			ctx,
			content.partsTailId,
			args.partsTextAppend.delta,
		);
	}
	if (args.delta) {
		await appendChatContent(ctx, content.textId, args.delta);
		content = { ...content, hasText: true };
	}
	await saveStreamContent(ctx, stream, content);
};
