import { encodeChatMessageWorkDuration } from "@workspace/ai/chat-message-metadata";
import {
	isNoteChatSettings,
	selectChatSettings,
} from "@workspace/ai/chat-settings";
import {
	createCanonicalLocalFolderToolContinuation,
	hasPendingLocalFolderToolCalls,
} from "@workspace/ai/local-folder-tool-contract";
import {
	normalizeStoredUiMessage,
	parseUiMessagePartsJson,
	type StoredUiMessageRole,
} from "@workspace/ai/ui-message-codec";
import { ConvexError, type ObjectType, v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import {
	internalMutation,
	internalQuery,
	mutation,
	query,
} from "./_generated/server";
import { deleteQueuedMessage } from "./assistantQueuedMessageAttachments";
import {
	appendAssistantRunEvent,
	deleteRunEventsBatch,
} from "./assistantRunEvents";
import {
	commitAssistantRunGenerationBoundary,
	generationBoundaryAcceptanceValidator,
} from "./assistantRunGenerationBoundaryState";
import { deleteAssistantRunJob } from "./assistantRunJobState";
import {
	getActiveRunForChat,
	getOwnedActiveChatById,
	requireOwnedActiveChatAndRun,
} from "./assistantRunLifecycle";
import {
	cleanupAssistantRunToolExecutions,
	supersedeActiveRunForChat,
} from "./assistantRunStateMachine";
import { activeStreamAppendFields } from "./assistantRunStreamModel";
import {
	appendAssistantRunStream,
	createAssistantRunStream,
	type getActiveStreamForRun,
	getActiveStreamRowForChat,
	hydrateActiveStream,
	releaseActiveStreamContent,
	replaceAssistantRunStream,
} from "./assistantRunStreamState";
import {
	moveLinkedAutomationToFreshChat,
	pauseLinkedAutomationForChat,
	resumeLinkedAutomationForChat,
} from "./automationRunStateMachine";
import { deleteChatMessageAttachmentReferences } from "./chatAttachmentReferences";
import { releaseChatContent } from "./chatContentStorage";
import { clearChatContextState } from "./chatContextCompactions";
import { normalizeChatPreview } from "./chatFormatting";
import {
	hydrateChatMessage,
	selectChatMessageBatch,
} from "./chatMessageContent";
import { writeChatMessage } from "./chatMessagePersistence";
import { upsertChatPreferences } from "./chatPreferences";
import {
	requireValidNoteChatProject,
	resolveChatProjectIdForSave,
} from "./chatProjectState";
import {
	type ChatSettings,
	chatSettingsFields,
	chatSettingsValidator,
} from "./chatSettingsModel";
import { syncAssistantRunToolCalls } from "./chatToolCalls";
import { clearUnreadAssistantCompletion } from "./chatUnreadState";
import {
	clampWhitespace,
	createResourceAccess,
	getAuthorName,
	requireOwnedWorkspace,
	truncate,
	uppercaseFirstCharacter,
} from "./domain";
import { requireOwnedProjectForOwner } from "./projects";

const chatRoleValidator = v.union(v.literal("user"), v.literal("assistant"));

const chatFields = {
	_id: v.id("chats"),
	_creationTime: v.number(),
	ownerTokenIdentifier: v.string(),
	workspaceId: v.id("workspaces"),
	projectId: v.union(v.id("projects"), v.null()),
	authorName: v.optional(v.string()),
	chatId: v.string(),
	noteId: v.optional(v.id("notes")),
	forkedFromChatId: v.optional(v.string()),
	forkedFromMessageId: v.optional(v.string()),
	historyOmittedBefore: v.optional(v.boolean()),
	isStarred: v.optional(v.boolean()),
	starredSortOrder: v.number(),
	title: v.string(),
	preview: v.string(),
	...chatSettingsFields,
	unreadAssistantCompletedAt: v.optional(v.number()),
	isArchived: v.boolean(),
	archivedAt: v.optional(v.number()),
	archiveCause: v.optional(v.union(v.literal("user"), v.literal("note"))),
	createdAt: v.number(),
	updatedAt: v.number(),
	lastMessageAt: v.number(),
};

export const chatValidator = v.object(chatFields);

const chatMessageFields = {
	_id: v.id("chatMessages"),
	_creationTime: v.number(),
	chatId: v.id("chats"),
	ownerTokenIdentifier: v.string(),
	messageId: v.string(),
	role: chatRoleValidator,
	partsJson: v.string(),
	metadataJson: v.optional(v.string()),
	text: v.string(),
	createdAt: v.number(),
};

export const chatMessageValidator = v.object(chatMessageFields);

const chatActiveStreamValidator = v.object({
	_id: v.id("chatActiveStreams"),
	_creationTime: v.number(),
	runId: v.id("assistantRuns"),
	chatId: v.id("chats"),
	assistantMessageId: v.string(),
	text: v.string(),
	partsJson: v.string(),
	updatedAt: v.number(),
});

const storedUiMessageSnapshotFields = {
	id: v.string(),
	role: chatRoleValidator,
	partsJson: v.string(),
	metadataJson: v.optional(v.string()),
	createdAt: v.number(),
};

const storedUiMessageSnapshotValidator = v.object(
	storedUiMessageSnapshotFields,
);

const storedUiMessageValidator = v.object({
	...storedUiMessageSnapshotFields,
	text: v.string(),
});

export const chatMessageInputValidator = v.object({
	id: v.string(),
	role: chatRoleValidator,
	partsJson: v.string(),
	metadataJson: v.optional(v.string()),
	text: v.string(),
	createdAt: v.number(),
});

const removeAllChatsResultValidator = v.object({
	deletedCount: v.number(),
	hasMore: v.boolean(),
});

const chatRetirementBatchResultValidator = v.object({
	deletedMessageCount: v.number(),
	hasMore: v.boolean(),
	retiredChat: v.boolean(),
});

type RemoveAllChatsResult = {
	deletedCount: number;
	hasMore: boolean;
};

const MAX_CHAT_TITLE_LENGTH = 80;
const MAX_RETURNED_CHATS = 100;
const MAX_CHAT_MESSAGE_SNAPSHOT_SIZE = 200;
const REMOVE_CHAT_MESSAGES_BATCH_SIZE = 100;
const REMOVE_CHAT_RUNTIME_BATCH_SIZE = 100;
const NOTE_CHAT_BATCH_SIZE = 25;

type ChatArchiveCause = NonNullable<Doc<"chats">["archiveCause"]>;
type ChatArchiveTransition =
	| { state: "archived"; cause: ChatArchiveCause }
	| { state: "active" };

const { requireIdentity, requireTokenIdentifier } =
	createResourceAccess("chats");

const normalizeChatTitle = (value: string | undefined) => {
	const normalized = clampWhitespace(value ?? "");

	return normalized
		? truncate(uppercaseFirstCharacter(normalized), MAX_CHAT_TITLE_LENGTH)
		: "New chat";
};

const normalizeOptionalChatTitle = (value: string | undefined) =>
	value === undefined ? undefined : normalizeChatTitle(value);

const getOwnedChatById = async (
	ctx: QueryCtx | MutationCtx,
	ownerTokenIdentifier: string,
	workspaceId: Id<"workspaces">,
	chatId: string,
) =>
	await ctx.db
		.query("chats")
		.withIndex("by_ownerTokenIdentifier_and_workspaceId_and_chatId", (q) =>
			q
				.eq("ownerTokenIdentifier", ownerTokenIdentifier)
				.eq("workspaceId", workspaceId)
				.eq("chatId", chatId),
		)
		.unique();

const resolveChatSettingsForSave = (
	existingChat: Doc<"chats"> | null,
	settings: ChatSettings | undefined,
): ChatSettings => {
	if (settings) {
		return settings;
	}
	if (!existingChat) {
		throw new ConvexError({
			code: "CHAT_SETTINGS_REQUIRED",
			message: "New chats require explicit chat settings.",
		});
	}

	return selectChatSettings(existingChat);
};

const requireValidNoteChatSettings = (
	noteId: Id<"notes"> | undefined,
	settings: ChatSettings,
) => {
	if (noteId && !isNoteChatSettings(settings)) {
		throw new ConvexError({
			code: "INVALID_NOTE_CHAT_SETTINGS",
			message: "Note chats require default mode with web search disabled.",
		});
	}
};

const moveAutomationToFreshChat = async (
	ctx: MutationCtx,
	chat: Doc<"chats">,
	now = Date.now(),
) => {
	await moveLinkedAutomationToFreshChat(
		ctx,
		chat.ownerTokenIdentifier,
		chat.workspaceId,
		chat.chatId,
		chat.projectId,
		now,
	);
};

/**
 * The one chat archive transition: records why the chat was archived and
 * pauses or resumes its linked automation, whether the user or a note cascade
 * moved it.
 */
const applyChatArchiveTransition = async (
	ctx: MutationCtx,
	chat: Doc<"chats">,
	transition: ChatArchiveTransition,
	timestamp: number,
) => {
	const isArchived = transition.state === "archived";
	await ctx.db.patch(chat._id, {
		isArchived,
		archivedAt: isArchived ? timestamp : undefined,
		archiveCause: isArchived ? transition.cause : undefined,
		updatedAt: timestamp,
	});

	if (isArchived) {
		await pauseLinkedAutomationForChat(
			ctx,
			chat.ownerTokenIdentifier,
			chat.workspaceId,
			chat.chatId,
			timestamp,
		);
	} else {
		await resumeLinkedAutomationForChat(
			ctx,
			chat.ownerTokenIdentifier,
			chat.workspaceId,
			chat.chatId,
			timestamp,
		);
	}
};

const setOwnedChatArchiveState = async (
	ctx: MutationCtx,
	args: {
		workspaceId: Id<"workspaces">;
		chatId: string;
	},
	state: ChatArchiveTransition["state"],
) => {
	const ownerTokenIdentifier = await requireTokenIdentifier(ctx);
	await requireOwnedWorkspace(ctx, ownerTokenIdentifier, args.workspaceId);
	const chat = await getOwnedChatById(
		ctx,
		ownerTokenIdentifier,
		args.workspaceId,
		args.chatId,
	);

	if (!chat) {
		return null;
	}

	await applyChatArchiveTransition(
		ctx,
		chat,
		state === "archived" ? { state, cause: "user" } : { state },
		Date.now(),
	);

	return null;
};

const getStoredChatMessages = async (
	ctx: QueryCtx | MutationCtx,
	chatId: Doc<"chats">["_id"],
) => {
	const messages = await ctx.db
		.query("chatMessages")
		.withIndex("by_chatId_and_createdAt", (q) => q.eq("chatId", chatId))
		.order("desc")
		.take(MAX_CHAT_MESSAGE_SNAPSHOT_SIZE);
	const selected = await selectChatMessageBatch(ctx, messages);
	return await Promise.all(
		selected.map((message) => hydrateChatMessage(ctx, message)),
	);
};

const deleteChatRuntimeBatch = async (
	ctx: MutationCtx,
	chatId: Doc<"chats">["_id"],
) => {
	const [
		activeStreams,
		queuedMessages,
		queuedMessageAcceptances,
		steerInputs,
		toolCalls,
		runs,
	] = await Promise.all([
		ctx.db
			.query("chatActiveStreams")
			.withIndex("by_chatId", (q) => q.eq("chatId", chatId))
			.take(REMOVE_CHAT_RUNTIME_BATCH_SIZE),
		ctx.db
			.query("assistantQueuedMessages")
			.withIndex("by_chatId_and_createdAt", (q) => q.eq("chatId", chatId))
			.take(REMOVE_CHAT_RUNTIME_BATCH_SIZE),
		ctx.db
			.query("assistantQueuedMessageAcceptances")
			.withIndex("by_chatId", (q) => q.eq("chatId", chatId))
			.take(REMOVE_CHAT_RUNTIME_BATCH_SIZE),
		ctx.db
			.query("assistantRunSteerInputs")
			.withIndex("by_chatId", (q) => q.eq("chatId", chatId))
			.take(REMOVE_CHAT_RUNTIME_BATCH_SIZE),
		ctx.db
			.query("chatToolCalls")
			.withIndex("by_chatId", (q) => q.eq("chatId", chatId))
			.take(REMOVE_CHAT_RUNTIME_BATCH_SIZE),
		ctx.db
			.query("assistantRuns")
			.withIndex("by_chatId", (q) => q.eq("chatId", chatId))
			.take(REMOVE_CHAT_RUNTIME_BATCH_SIZE),
	]);

	const eventBatchesHaveMore = await Promise.all(
		runs.map((run) =>
			deleteRunEventsBatch(ctx, run._id, REMOVE_CHAT_RUNTIME_BATCH_SIZE),
		),
	);
	const deletableRuns = runs.filter((_, index) => !eventBatchesHaveMore[index]);
	await Promise.all(
		deletableRuns.map((run) => cleanupAssistantRunToolExecutions(ctx, run._id)),
	);

	for (const stream of activeStreams) {
		await releaseActiveStreamContent(ctx, stream);
		await ctx.db.delete(stream._id);
	}

	for (const toolCall of toolCalls) {
		await releaseChatContent(ctx, toolCall.contentId);
		await ctx.db.delete(toolCall._id);
	}

	await Promise.all([
		clearChatContextState(ctx, chatId),
		...queuedMessages.map((message) => deleteQueuedMessage(ctx, message._id)),
		...queuedMessageAcceptances.map((acceptance) =>
			ctx.db.delete(acceptance._id),
		),
		...steerInputs.map((input) => ctx.db.delete(input._id)),

		...deletableRuns.map((run) => deleteAssistantRunJob(ctx, run._id)),
		...deletableRuns.map((run) => ctx.db.delete(run._id)),
	]);

	return {
		hasMore:
			activeStreams.length === REMOVE_CHAT_RUNTIME_BATCH_SIZE ||
			queuedMessages.length === REMOVE_CHAT_RUNTIME_BATCH_SIZE ||
			queuedMessageAcceptances.length === REMOVE_CHAT_RUNTIME_BATCH_SIZE ||
			steerInputs.length === REMOVE_CHAT_RUNTIME_BATCH_SIZE ||
			toolCalls.length === REMOVE_CHAT_RUNTIME_BATCH_SIZE ||
			runs.length === REMOVE_CHAT_RUNTIME_BATCH_SIZE ||
			eventBatchesHaveMore.some(Boolean),
	};
};

const deleteChatRuntimeRecords = async (
	ctx: MutationCtx,
	chatId: Doc<"chats">["_id"],
) => {
	await supersedeActiveRunForChat(ctx, chatId);
	const result = await deleteChatRuntimeBatch(ctx, chatId);

	if (result.hasMore) {
		await ctx.scheduler.runAfter(0, internal.chats.removeChatRuntimeRecords, {
			chatId,
		});
	}
};

const toStoredUiMessageSnapshot = (
	message: Awaited<ReturnType<typeof getStoredChatMessages>>[number],
) => ({
	id: message.messageId,
	role: message.role,
	partsJson: message.partsJson,
	metadataJson: message.metadataJson,
	createdAt: message.createdAt,
});

const toActiveStreamMessageSnapshot = (
	stream: NonNullable<Awaited<ReturnType<typeof getActiveStreamForRun>>>,
): StoredUiMessageSnapshot => ({
	id: stream.assistantMessageId,
	role: "assistant",
	partsJson: stream.partsJson,
	createdAt: stream._creationTime,
});

type StoredUiMessageSnapshot = {
	id: string;
	role: StoredUiMessageRole;
	partsJson: string;
	metadataJson?: string;
	createdAt: number;
};

type StoredUiMessage = StoredUiMessageSnapshot & {
	text: string;
};

const withActiveStreamSnapshot = async <T extends StoredUiMessageSnapshot>(
	ctx: QueryCtx | MutationCtx,
	chatId: Doc<"chats">["_id"],
	messages: T[],
	toActiveMessage: (
		stream: NonNullable<Awaited<ReturnType<typeof getActiveStreamForRun>>>,
	) => T,
) => {
	const streamRow = await getActiveStreamRowForChat(ctx, chatId);
	if (
		!streamRow?.hasContent ||
		messages.some((message) => message.id === streamRow.assistantMessageId)
	) {
		return messages;
	}
	// Parts-only snapshots (tool calls before any text) stay hidden.
	const stream = await hydrateActiveStream(ctx, streamRow);
	return stream.text.length > 0
		? [...messages, toActiveMessage(stream)]
		: messages;
};

const getStoredUiMessagesForOwner = async (
	ctx: QueryCtx,
	ownerTokenIdentifier: string,
	workspaceId: Id<"workspaces">,
	chatId: string,
): Promise<StoredUiMessage[]> => {
	const chat = await getOwnedActiveChatById(
		ctx,
		ownerTokenIdentifier,
		workspaceId,
		chatId,
	);

	if (!chat) {
		return [];
	}

	const messages = await getStoredChatMessages(ctx, chat._id);
	const storedMessages = messages.reverse().map((message) => ({
		...toStoredUiMessageSnapshot(message),
		text: message.text,
		createdAt: message.createdAt,
	}));

	return await withActiveStreamSnapshot(
		ctx,
		chat._id,
		storedMessages,
		(stream): StoredUiMessage => ({
			...toActiveStreamMessageSnapshot(stream),
			text: stream.text,
		}),
	);
};

const requireOwnedNoteId = async (
	ctx: QueryCtx | MutationCtx,
	ownerTokenIdentifier: string,
	workspaceId: Id<"workspaces">,
	noteId: Id<"notes">,
) => {
	const note = await ctx.db.get(noteId);

	if (
		!note ||
		note.ownerTokenIdentifier !== ownerTokenIdentifier ||
		note.workspaceId !== workspaceId
	) {
		throw new ConvexError({
			code: "NOTE_NOT_FOUND",
			message: "Note not found.",
		});
	}

	return note;
};

const shouldReplaceChatTitle = (
	chat: Doc<"chats"> | null,
	nextTitle: string,
) => {
	if (!chat) {
		return true;
	}

	if (chat.title === "New chat") {
		return true;
	}

	return clampWhitespace(chat.title).length === 0 && nextTitle !== "New chat";
};

const deleteChatMessageBatch = async (
	ctx: MutationCtx,
	chatId: Doc<"chats">["_id"],
) => {
	const activeMessages = await ctx.db
		.query("chatMessages")
		.withIndex("by_chatId_and_createdAt", (q) => q.eq("chatId", chatId))
		.take(REMOVE_CHAT_MESSAGES_BATCH_SIZE);
	if (activeMessages.length > 0) {
		await deleteChatMessageAttachmentReferences(ctx, activeMessages);
		for (const message of activeMessages) {
			await releaseChatContent(ctx, message.contentId);
			await ctx.db.delete(message._id);
		}
		let hasPreservedBranches =
			activeMessages.length === REMOVE_CHAT_MESSAGES_BATCH_SIZE;
		if (!hasPreservedBranches) {
			const [branch, branchMessage] = await Promise.all([
				ctx.db
					.query("chatBranches")
					.withIndex("by_chatId_and_createdAt", (q) => q.eq("chatId", chatId))
					.first(),
				ctx.db
					.query("chatBranchMessages")
					.withIndex("by_chatId", (q) => q.eq("chatId", chatId))
					.first(),
			]);
			hasPreservedBranches = branch !== null || branchMessage !== null;
		}
		return {
			deletedCount: activeMessages.length,
			hasMore: hasPreservedBranches,
		};
	}

	const branchMessages = await ctx.db
		.query("chatBranchMessages")
		.withIndex("by_chatId", (q) => q.eq("chatId", chatId))
		.take(REMOVE_CHAT_MESSAGES_BATCH_SIZE);
	if (branchMessages.length > 0) {
		await deleteChatMessageAttachmentReferences(ctx, branchMessages);
		for (const message of branchMessages) {
			await releaseChatContent(ctx, message.contentId);
			await ctx.db.delete(message._id);
		}
		return {
			deletedCount: branchMessages.length,
			hasMore: true,
		};
	}

	const branches = await ctx.db
		.query("chatBranches")
		.withIndex("by_chatId_and_createdAt", (q) => q.eq("chatId", chatId))
		.take(REMOVE_CHAT_MESSAGES_BATCH_SIZE);
	await Promise.all(branches.map((branch) => ctx.db.delete(branch._id)));
	return {
		deletedCount: 0,
		hasMore: branches.length === REMOVE_CHAT_MESSAGES_BATCH_SIZE,
	};
};

export const saveMessageForOwnerInternal = async (
	ctx: MutationCtx,
	args: {
		ownerTokenIdentifier: string;
		workspaceId: Id<"workspaces">;
		authorName?: string;
		chatId: string;
		projectId?: Id<"projects"> | null;
		noteId?: Id<"notes">;
		title?: string;
		settings?: ChatSettings;
		forceTitle?: boolean;
		message: {
			id: string;
			role: StoredUiMessageRole;
			partsJson: string;
			metadataJson?: string;
			text: string;
			createdAt: number;
		};
	},
) => {
	await requireOwnedWorkspace(ctx, args.ownerTokenIdentifier, args.workspaceId);
	let normalizedMessage: typeof args.message;
	try {
		normalizedMessage = await normalizeStoredUiMessage(args.message);
	} catch {
		throw new ConvexError({
			code: "INVALID_CHAT_MESSAGE",
			message: "Chat message does not match the Stored UI Message contract.",
		});
	}
	const now = Date.now();
	const normalizedTitle = normalizeOptionalChatTitle(args.title);
	const normalizedPreview = normalizeChatPreview(normalizedMessage.text);
	const messageCreatedAt = normalizedMessage.createdAt || now;
	const storedChatId = clampWhitespace(args.chatId);
	const storedNoteId = args.noteId ?? undefined;
	const storedMessageId =
		clampWhitespace(normalizedMessage.id) ||
		`msg-${now}-${Math.random().toString(36).slice(2, 10)}`;

	if (storedNoteId) {
		await requireOwnedNoteId(
			ctx,
			args.ownerTokenIdentifier,
			args.workspaceId,
			storedNoteId,
		);
	}

	const existingChat = await getOwnedChatById(
		ctx,
		args.ownerTokenIdentifier,
		args.workspaceId,
		storedChatId,
	);
	const storedProjectId = await resolveChatProjectIdForSave(
		ctx,
		existingChat,
		args.ownerTokenIdentifier,
		args.workspaceId,
		args.projectId,
	);
	const chatSettings = resolveChatSettingsForSave(existingChat, args.settings);
	requireValidNoteChatSettings(
		existingChat?.noteId ?? storedNoteId,
		chatSettings,
	);
	requireValidNoteChatProject(
		existingChat?.noteId ?? storedNoteId,
		storedProjectId,
	);

	const chatId =
		existingChat?._id ??
		(await ctx.db.insert("chats", {
			ownerTokenIdentifier: args.ownerTokenIdentifier,
			workspaceId: args.workspaceId,
			projectId: storedProjectId,
			authorName: args.authorName,
			chatId: storedChatId,
			noteId: storedNoteId,
			isStarred: false,
			starredSortOrder: now,
			title: normalizedTitle ?? "New chat",
			preview: normalizedPreview,
			...chatSettings,
			isArchived: false,
			archivedAt: undefined,
			createdAt: now,
			updatedAt: now,
			lastMessageAt: messageCreatedAt,
		}));

	if (existingChat) {
		const nextTitle =
			normalizedTitle &&
			(args.forceTitle || shouldReplaceChatTitle(existingChat, normalizedTitle))
				? normalizedTitle
				: existingChat.title;

		await ctx.db.patch(existingChat._id, {
			chatId: storedChatId,
			projectId: storedProjectId,
			noteId: existingChat.noteId ?? storedNoteId,
			authorName: existingChat.authorName ?? args.authorName,
			workspaceId: args.workspaceId,
			title: nextTitle,
			preview: normalizedPreview,
			...chatSettings,
			isArchived: false,
			archivedAt: undefined,
			archiveCause: undefined,
			updatedAt: now,
			lastMessageAt: messageCreatedAt,
		});
		if (existingChat.projectId !== storedProjectId) {
			await clearChatContextState(ctx, existingChat._id);
		}
	}

	const messageId = await writeChatMessage(ctx, {
		chatId,
		ownerTokenIdentifier: args.ownerTokenIdentifier,
		messageId: storedMessageId,
		role: normalizedMessage.role,
		partsJson: normalizedMessage.partsJson,
		metadataJson: normalizedMessage.metadataJson,
		text: normalizedMessage.text,
		createdAt: messageCreatedAt,
	});

	const [chat, message] = await Promise.all([
		ctx.db.get(chatId),
		ctx.db.get(messageId),
	]);

	if (!chat || !message) {
		throw new ConvexError({
			code: "CHAT_SAVE_FAILED",
			message: "Failed to save chat message.",
		});
	}

	return {
		chat,
		message: await hydrateChatMessage(ctx, message),
	};
};

export const list = query({
	args: {
		workspaceId: v.id("workspaces"),
	},
	returns: v.array(chatValidator),
	handler: async (ctx, args) => {
		const ownerTokenIdentifier = await requireTokenIdentifier(ctx);
		await requireOwnedWorkspace(ctx, ownerTokenIdentifier, args.workspaceId);

		return await ctx.db
			.query("chats")
			.withIndex("by_owner_ws_chat_arch_upd", (q) =>
				q
					.eq("ownerTokenIdentifier", ownerTokenIdentifier)
					.eq("workspaceId", args.workspaceId)
					.eq("isArchived", false),
			)
			.order("desc")
			.take(MAX_RETURNED_CHATS);
	},
});

export const listArchived = query({
	args: {
		workspaceId: v.id("workspaces"),
	},
	returns: v.array(chatValidator),
	handler: async (ctx, args) => {
		const ownerTokenIdentifier = await requireTokenIdentifier(ctx);
		await requireOwnedWorkspace(ctx, ownerTokenIdentifier, args.workspaceId);

		return await ctx.db
			.query("chats")
			.withIndex("by_owner_ws_chat_arch_upd", (q) =>
				q
					.eq("ownerTokenIdentifier", ownerTokenIdentifier)
					.eq("workspaceId", args.workspaceId)
					.eq("isArchived", true),
			)
			.order("desc")
			.take(MAX_RETURNED_CHATS);
	},
});

export const listForNote = query({
	args: {
		workspaceId: v.id("workspaces"),
		noteId: v.id("notes"),
	},
	returns: v.array(chatValidator),
	handler: async (ctx, args) => {
		const ownerTokenIdentifier = await requireTokenIdentifier(ctx);
		await requireOwnedWorkspace(ctx, ownerTokenIdentifier, args.workspaceId);
		await requireOwnedNoteId(
			ctx,
			ownerTokenIdentifier,
			args.workspaceId,
			args.noteId,
		);

		return await ctx.db
			.query("chats")
			.withIndex("by_owner_ws_note_chat_arch_upd", (q) =>
				q
					.eq("ownerTokenIdentifier", ownerTokenIdentifier)
					.eq("workspaceId", args.workspaceId)
					.eq("noteId", args.noteId)
					.eq("isArchived", false),
			)
			.order("desc")
			.take(MAX_RETURNED_CHATS);
	},
});

export const getSession = query({
	args: {
		workspaceId: v.id("workspaces"),
		chatId: v.string(),
	},
	returns: v.union(chatValidator, v.null()),
	handler: async (ctx, args) => {
		const ownerTokenIdentifier = await requireTokenIdentifier(ctx);
		return await getOwnedActiveChatById(
			ctx,
			ownerTokenIdentifier,
			args.workspaceId,
			args.chatId,
		);
	},
});

export const markAssistantCompletionRead = mutation({
	args: {
		workspaceId: v.id("workspaces"),
		chatId: v.string(),
	},
	returns: v.null(),
	handler: async (ctx, args) => {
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

		await clearUnreadAssistantCompletion(ctx, chat);
		return null;
	},
});

export const toggleStar = mutation({
	args: {
		workspaceId: v.id("workspaces"),
		chatId: v.string(),
	},
	returns: v.object({
		isStarred: v.boolean(),
	}),
	handler: async (ctx, args) => {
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

		const isStarred = !(chat.isStarred ?? false);
		const now = Date.now();

		await ctx.db.patch(chat._id, {
			isStarred,
			starredSortOrder: isStarred ? now : chat.starredSortOrder,
			updatedAt: now,
		});

		return {
			isStarred,
		};
	},
});

export const getMessagesSnapshot = query({
	args: {
		workspaceId: v.id("workspaces"),
		chatId: v.string(),
		targetMessageId: v.optional(v.string()),
	},
	returns: v.array(storedUiMessageSnapshotValidator),
	handler: async (ctx, args) => {
		const ownerTokenIdentifier = await requireTokenIdentifier(ctx);
		const chat = await getOwnedActiveChatById(
			ctx,
			ownerTokenIdentifier,
			args.workspaceId,
			args.chatId,
		);

		if (!chat) {
			return [];
		}

		const messages = await getStoredChatMessages(ctx, chat._id);
		const targetMessageId = args.targetMessageId;
		if (
			targetMessageId &&
			!messages.some((message) => message.messageId === targetMessageId)
		) {
			const target = await ctx.db
				.query("chatMessages")
				.withIndex("by_chatId_and_messageId", (q) =>
					q.eq("chatId", chat._id).eq("messageId", targetMessageId),
				)
				.unique();
			if (target) messages.push(await hydrateChatMessage(ctx, target));
		}

		return await withActiveStreamSnapshot(
			ctx,
			chat._id,
			messages.reverse().map(toStoredUiMessageSnapshot),
			toActiveStreamMessageSnapshot,
		);
	},
});

export const getMessagesForOwner = internalQuery({
	args: {
		ownerTokenIdentifier: v.string(),
		workspaceId: v.id("workspaces"),
		chatId: v.string(),
	},
	returns: v.array(storedUiMessageValidator),
	handler: async (ctx, args) => {
		return await getStoredUiMessagesForOwner(
			ctx,
			args.ownerTokenIdentifier,
			args.workspaceId,
			args.chatId,
		);
	},
});

/**
 * Retires one chat. The first batch deletes only the chat row (after the
 * optional `archivedAt` eligibility check) and its runtime, so a chat can never
 * be restored, unarchived, or posted to while its messages are still being
 * removed; later batches only remove messages that are already unreachable.
 */
export const retireChatRecordBatch = internalMutation({
	args: {
		chatId: v.id("chats"),
		archivedAt: v.optional(v.number()),
	},
	returns: chatRetirementBatchResultValidator,
	handler: async (ctx, args) => {
		const chat = await ctx.db.get(args.chatId);

		if (chat) {
			if (
				args.archivedAt !== undefined &&
				!(chat.isArchived && chat.archivedAt === args.archivedAt)
			) {
				return {
					deletedMessageCount: 0,
					hasMore: false,
					retiredChat: false,
				};
			}
			await moveAutomationToFreshChat(ctx, chat);
			await deleteChatRuntimeRecords(ctx, args.chatId);
			await ctx.db.delete(args.chatId);

			// Keep the row-retiring transaction small for inline callers; the
			// now-unreachable messages are removed by continuation batches.
			return {
				deletedMessageCount: 0,
				hasMore: true,
				retiredChat: true,
			};
		}

		const result = await deleteChatMessageBatch(ctx, args.chatId);

		return {
			deletedMessageCount: result.deletedCount,
			hasMore: result.hasMore,
			retiredChat: false,
		};
	},
});

export const removeChatRuntimeRecords = internalMutation({
	args: {
		chatId: v.id("chats"),
	},
	returns: v.null(),
	handler: async (ctx, args) => {
		const result = await deleteChatRuntimeBatch(ctx, args.chatId);

		if (result.hasMore) {
			await ctx.scheduler.runAfter(0, internal.chats.removeChatRuntimeRecords, {
				chatId: args.chatId,
			});
		}

		return null;
	},
});

const noteArchiveChatsArgs = {
	ownerTokenIdentifier: v.string(),
	workspaceId: v.id("workspaces"),
	noteId: v.id("notes"),
	isArchived: v.boolean(),
	cursor: v.optional(v.string()),
};

/**
 * Applies a note's archive state to one bounded batch of its chats and
 * schedules {@link applyNoteArchiveStateToChats} for the rest. Archiving
 * records the note as the cause; restoring skips chats the user archived
 * independently. Callers must have just committed the note's `isArchived`.
 */
export const applyNoteArchiveStateToChatsBatch = async (
	ctx: MutationCtx,
	args: ObjectType<typeof noteArchiveChatsArgs>,
) => {
	const chatsInSourceState = ctx.db
		.query("chats")
		.withIndex("by_owner_ws_note_chat_arch_upd", (q) =>
			q
				.eq("ownerTokenIdentifier", args.ownerTokenIdentifier)
				.eq("workspaceId", args.workspaceId)
				.eq("noteId", args.noteId)
				.eq("isArchived", !args.isArchived),
		);
	const timestamp = Date.now();

	if (args.isArchived) {
		// Archived chats leave the active range, so each batch restarts at the front.
		const chats = await chatsInSourceState.take(NOTE_CHAT_BATCH_SIZE);
		for (const chat of chats) {
			await applyChatArchiveTransition(
				ctx,
				chat,
				{ state: "archived", cause: "note" },
				timestamp,
			);
		}
		if (chats.length === NOTE_CHAT_BATCH_SIZE) {
			await ctx.scheduler.runAfter(
				0,
				internal.chats.applyNoteArchiveStateToChats,
				args,
			);
		}
		return;
	}

	// User-archived chats stay in the archived range, so restore pages by cursor.
	const page = await chatsInSourceState.paginate({
		numItems: NOTE_CHAT_BATCH_SIZE,
		cursor: args.cursor ?? null,
	});
	for (const chat of page.page) {
		if (chat.archiveCause !== "user") {
			await applyChatArchiveTransition(
				ctx,
				chat,
				{ state: "active" },
				timestamp,
			);
		}
	}
	if (!page.isDone) {
		await ctx.scheduler.runAfter(
			0,
			internal.chats.applyNoteArchiveStateToChats,
			{ ...args, cursor: page.continueCursor },
		);
	}
};

/**
 * Continuation batch of {@link applyNoteArchiveStateToChatsBatch}, fenced on
 * the note's current archive state so a continuation left over from an earlier
 * trash or restore stops instead of undoing a newer transition.
 */
export const applyNoteArchiveStateToChats = internalMutation({
	args: noteArchiveChatsArgs,
	returns: v.null(),
	handler: async (ctx, args) => {
		const note = await ctx.db.get(args.noteId);

		if (
			note?.ownerTokenIdentifier === args.ownerTokenIdentifier &&
			note.workspaceId === args.workspaceId &&
			note.isArchived === args.isArchived
		) {
			await applyNoteArchiveStateToChatsBatch(ctx, args);
		}
		return null;
	},
});

export const saveMessage = mutation({
	args: {
		workspaceId: v.id("workspaces"),
		chatId: v.string(),
		projectId: v.union(v.id("projects"), v.null()),
		noteId: v.optional(v.id("notes")),
		title: v.optional(v.string()),
		settings: chatSettingsValidator,
		forceTitle: v.optional(v.boolean()),
		message: chatMessageInputValidator,
	},
	returns: v.object({
		chat: chatValidator,
		message: chatMessageValidator,
	}),
	handler: async (ctx, args) => {
		const identity = await requireIdentity(ctx);
		const ownerTokenIdentifier = identity.tokenIdentifier;
		return await saveMessageForOwnerInternal(ctx, {
			ownerTokenIdentifier,
			workspaceId: args.workspaceId,
			authorName: getAuthorName(identity),
			chatId: args.chatId,
			projectId: args.projectId,
			noteId: args.noteId,
			title: args.title,
			settings: args.settings,
			message: args.message,
		});
	},
});

export const completeLocalFolderToolMessage = mutation({
	args: {
		workspaceId: v.id("workspaces"),
		chatId: v.string(),
		message: chatMessageInputValidator,
	},
	returns: chatMessageValidator,
	handler: async (ctx, args) => {
		const identity = await requireIdentity(ctx);
		const ownerTokenIdentifier = identity.tokenIdentifier;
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

		const run = await getActiveRunForChat(ctx, chat._id);
		if (
			run?.producer !== "web" ||
			!run.localCapabilitySession ||
			(run.status !== "running" && run.status !== "waiting_for_user") ||
			run.assistantMessageId !== args.message.id
		) {
			throw new ConvexError({
				code: "INVALID_LOCAL_FOLDER_TOOL_MESSAGE",
				message: "Local folder tool output requires its current assistant run.",
			});
		}

		const existingMessage = await ctx.db
			.query("chatMessages")
			.withIndex("by_chatId_and_messageId", (q) =>
				q.eq("chatId", chat._id).eq("messageId", args.message.id),
			)
			.unique();
		if (!existingMessage) {
			throw new ConvexError({
				code: "LOCAL_FOLDER_TOOL_MESSAGE_NOT_FOUND",
				message: "Local folder tool message was not found.",
			});
		}

		const existingContent = await hydrateChatMessage(ctx, existingMessage);
		const canonicalMessage = (() => {
			try {
				return createCanonicalLocalFolderToolContinuation({
					message: {
						id: args.message.id,
						role: args.message.role,
						parts: parseUiMessagePartsJson(args.message.partsJson),
					},
					storedMessage: {
						id: existingMessage.messageId,
						role: existingMessage.role,
						partsJson: existingContent.partsJson,
						metadataJson: existingMessage.metadataJson,
					},
				});
			} catch {
				throw new ConvexError({
					code: "INVALID_LOCAL_FOLDER_TOOL_MESSAGE",
					message: "Local folder tool message is invalid.",
				});
			}
		})();

		if (
			run.status === "running" &&
			!hasPendingLocalFolderToolCalls({
				role: existingMessage.role,
				parts: parseUiMessagePartsJson(existingContent.partsJson),
			})
		) {
			throw new ConvexError({
				code: "INVALID_LOCAL_FOLDER_TOOL_MESSAGE",
				message: "Local folder tool output was already accepted.",
			});
		}

		const normalizedMessage = await normalizeStoredUiMessage({
			id: existingMessage.messageId,
			role: canonicalMessage.role,
			partsJson: JSON.stringify(canonicalMessage.parts),
			metadataJson: existingMessage.metadataJson,
			text: existingContent.text,
			createdAt: existingMessage.createdAt,
		});
		const replacement = {
			chatId: existingMessage.chatId,
			ownerTokenIdentifier,
			messageId: existingMessage.messageId,
			role: "assistant" as const,
			partsJson: normalizedMessage.partsJson,
			metadataJson: normalizedMessage.metadataJson,
			text: normalizedMessage.text,
			createdAt: normalizedMessage.createdAt,
		};
		await writeChatMessage(ctx, replacement);
		await syncAssistantRunToolCalls(ctx, run, normalizedMessage.partsJson);
		if (run.status === "running") {
			await replaceAssistantRunStream(ctx, run, {
				text: normalizedMessage.text,
				partsJson: normalizedMessage.partsJson,
			});
		}

		await clearChatContextState(ctx, chat._id);

		const completedMessage = await ctx.db.get(existingMessage._id);
		if (!completedMessage) {
			throw new ConvexError({
				code: "CHAT_SAVE_FAILED",
				message: "Failed to save local folder tool message.",
			});
		}
		return await hydrateChatMessage(ctx, completedMessage);
	},
});

export const startActiveStream = mutation({
	args: {
		workspaceId: v.id("workspaces"),
		chatId: v.string(),
		runId: v.id("assistantRuns"),
		assistantMessageId: v.string(),
	},
	returns: chatActiveStreamValidator,
	handler: async (ctx, args) => {
		const ownerTokenIdentifier = await requireTokenIdentifier(ctx);
		const { run } = await requireOwnedActiveChatAndRun(ctx, {
			ownerTokenIdentifier,
			workspaceId: args.workspaceId,
			chatId: args.chatId,
			runId: args.runId,
			runNotFoundMessage: "Active assistant run not found.",
		});

		if (run.status !== "running") {
			throw new ConvexError({
				code: "ASSISTANT_RUN_NOT_FOUND",
				message: "Active assistant run not found.",
			});
		}

		if (run.assistantMessageId !== args.assistantMessageId) {
			throw new ConvexError({
				code: "ACTIVE_STREAM_NOT_FOUND",
				message: "Active stream snapshot not found.",
			});
		}

		// Desktop tools return to the same running generation after its HTTP
		// stream detaches. Its durable snapshot already exists and must survive
		// that handoff, including the text emitted before the tool call.
		if (run.localCapabilitySession) {
			const existingStream = await getActiveStreamRowForChat(ctx, run.chatId);
			if (
				existingStream?.runId === run._id &&
				existingStream.assistantMessageId === run.assistantMessageId
			) {
				return await hydrateActiveStream(ctx, existingStream);
			}
		}
		return await createAssistantRunStream(ctx, run);
	},
});

export const updateActiveStream = mutation({
	args: {
		workspaceId: v.id("workspaces"),
		chatId: v.string(),
		runId: v.id("assistantRuns"),
		assistantMessageId: v.string(),
		...activeStreamAppendFields,
	},
	returns: v.null(),
	handler: async (ctx, args) => {
		const ownerTokenIdentifier = await requireTokenIdentifier(ctx);
		const { run } = await requireOwnedActiveChatAndRun(ctx, {
			ownerTokenIdentifier,
			workspaceId: args.workspaceId,
			chatId: args.chatId,
			runId: args.runId,
			runNotFoundMessage: "Active assistant run not found.",
		});

		if (run.assistantMessageId !== args.assistantMessageId) {
			throw new ConvexError({
				code: "ACTIVE_STREAM_NOT_FOUND",
				message: "Active stream snapshot not found.",
			});
		}
		await appendAssistantRunStream(ctx, run, {
			delta: args.delta,
			partsJson: args.partsJson,
			partsTextAppend: args.partsTextAppend,
		});

		return null;
	},
});

export const continueActiveWebStreamGeneration = mutation({
	args: {
		workspaceId: v.id("workspaces"),
		chatId: v.string(),
		runId: v.id("assistantRuns"),
		assistantMessageId: v.string(),
		nextAssistantMessageId: v.string(),
		orderedMessageIds: v.array(v.string()),
		steerAcceptances: v.array(generationBoundaryAcceptanceValidator),
		completedAssistantMessages: v.array(chatMessageInputValidator),
		activeAssistantMessage: v.union(chatMessageInputValidator, v.null()),
	},
	returns: v.null(),
	handler: async (ctx, args) => {
		const identity = await requireIdentity(ctx);
		const ownerTokenIdentifier = identity.tokenIdentifier;
		const { run } = await requireOwnedActiveChatAndRun(ctx, {
			ownerTokenIdentifier,
			workspaceId: args.workspaceId,
			chatId: args.chatId,
			runId: args.runId,
		});
		if (run.producer !== "web" || run.status !== "running") {
			throw new ConvexError({
				code: "INVALID_ASSISTANT_RUN_TRANSITION",
				message: "Only a running web assistant can continue its generation.",
			});
		}
		if (args.steerAcceptances.length === 0) {
			throw new ConvexError({
				code: "INVALID_ASSISTANT_GENERATION_BOUNDARY",
				message: "Assistant generation boundary requires accepted steering.",
			});
		}
		if (run.assistantMessageId !== args.assistantMessageId) {
			if (run.assistantMessageId === args.nextAssistantMessageId) {
				const acceptanceMatches = await Promise.all(
					args.steerAcceptances.map(async (expected) => {
						const acceptance = await ctx.db
							.query("assistantQueuedMessageAcceptances")
							.withIndex("by_queuedMessageId_and_claimVersion", (q) =>
								q
									.eq("queuedMessageId", expected.queuedMessageId)
									.eq("claimVersion", expected.claimVersion),
							)
							.unique();
						return Boolean(
							acceptance &&
								acceptance.kind === "steer" &&
								acceptance.producer === "web" &&
								acceptance.runId === run._id &&
								acceptance.assistantMessageId === args.assistantMessageId &&
								acceptance.messageId === expected.messageId,
						);
					}),
				);
				if (acceptanceMatches.every(Boolean)) {
					return null;
				}
			}
			throw new ConvexError({
				code: "INVALID_ASSISTANT_RUN_TRANSITION",
				message: "Assistant run generation is no longer active.",
			});
		}

		const sequenceStart = Math.max(
			1,
			Date.now() - args.orderedMessageIds.length - 1,
		);
		await commitAssistantRunGenerationBoundary(ctx, {
			run,
			orderedMessageIds: args.orderedMessageIds,
			steerAcceptances: args.steerAcceptances,
			sequenceStart,
			mode: {
				type: "continue",
				nextAssistantMessageId: args.nextAssistantMessageId,
				completedAssistantMessages: args.completedAssistantMessages,
				activeAssistantMessage: args.activeAssistantMessage,
			},
			saveAssistantMessage: async (message) =>
				await saveMessageForOwnerInternal(ctx, {
					ownerTokenIdentifier,
					workspaceId: args.workspaceId,
					authorName: getAuthorName(identity),
					chatId: args.chatId,
					message,
				}),
		});
		return null;
	},
});

export const saveAssistantMessageForRun = mutation({
	args: {
		workspaceId: v.id("workspaces"),
		chatId: v.string(),
		runId: v.id("assistantRuns"),
		assistantMessageId: v.string(),
		noteId: v.optional(v.id("notes")),
		title: v.optional(v.string()),
		forceTitle: v.optional(v.boolean()),
		message: chatMessageInputValidator,
	},
	returns: v.union(
		v.object({
			chat: chatValidator,
			message: chatMessageValidator,
		}),
		v.null(),
	),
	handler: async (ctx, args) => {
		const identity = await requireIdentity(ctx);
		const ownerTokenIdentifier = identity.tokenIdentifier;
		const { run } = await requireOwnedActiveChatAndRun(ctx, {
			ownerTokenIdentifier,
			workspaceId: args.workspaceId,
			chatId: args.chatId,
			runId: args.runId,
		});

		if (
			run.status === "stopping" ||
			run.status === "stopped" ||
			run.status === "completed"
		) {
			return null;
		}
		if (
			run.assistantMessageId !== args.assistantMessageId ||
			args.message.id !== args.assistantMessageId
		) {
			throw new ConvexError({
				code: "ACTIVE_STREAM_NOT_FOUND",
				message: "Active stream snapshot not found.",
			});
		}

		if (run.status !== "running") {
			throw new ConvexError({
				code: "ASSISTANT_RUN_NOT_RUNNING",
				message: "Assistant message cannot be saved for a non-running run.",
			});
		}

		const savedMessage = await saveMessageForOwnerInternal(ctx, {
			ownerTokenIdentifier,
			workspaceId: args.workspaceId,
			authorName: getAuthorName(identity),
			chatId: args.chatId,
			noteId: args.noteId,
			title: args.title,
			forceTitle: args.forceTitle,
			message: {
				...args.message,
				role: "assistant",
				metadataJson: encodeChatMessageWorkDuration({
					metadataJson: args.message.metadataJson,
					startedAt: run.startedAt,
					completedAt: Date.now(),
				}),
			},
		});
		await appendAssistantRunEvent(ctx, run, {
			type: "message.completed",
			assistantMessageId: args.message.id,
		});

		return savedMessage;
	},
});

export const updateTitle = mutation({
	args: {
		workspaceId: v.id("workspaces"),
		chatId: v.string(),
		title: v.string(),
		onlyIfReplaceable: v.optional(v.boolean()),
	},
	returns: v.object({
		title: v.string(),
	}),
	handler: async (ctx, args) => {
		const ownerTokenIdentifier = await requireTokenIdentifier(ctx);
		await requireOwnedWorkspace(ctx, ownerTokenIdentifier, args.workspaceId);
		const chat = await getOwnedChatById(
			ctx,
			ownerTokenIdentifier,
			args.workspaceId,
			clampWhitespace(args.chatId),
		);

		if (!chat || chat.isArchived) {
			throw new ConvexError({
				code: "CHAT_NOT_FOUND",
				message: "Chat not found.",
			});
		}

		const normalizedTitle = normalizeChatTitle(args.title);
		const nextTitle =
			args.onlyIfReplaceable && !shouldReplaceChatTitle(chat, normalizedTitle)
				? chat.title
				: normalizedTitle;

		if (nextTitle !== chat.title) {
			await ctx.db.patch(chat._id, {
				title: nextTitle,
				updatedAt: Date.now(),
			});
		}

		return {
			title: nextTitle,
		};
	},
});

export const updateTitleForCompletedRun = internalMutation({
	args: {
		runId: v.id("assistantRuns"),
		title: v.string(),
	},
	returns: v.boolean(),
	handler: async (ctx, args) => {
		const run = await ctx.db.get(args.runId);
		if (run?.producer !== "convex" || run.status !== "completed") {
			return false;
		}
		const chat = await ctx.db.get(run.chatId);
		if (
			!chat ||
			chat.isArchived ||
			chat.ownerTokenIdentifier !== run.ownerTokenIdentifier ||
			chat.workspaceId !== run.workspaceId
		) {
			return false;
		}

		const title = normalizeChatTitle(args.title);
		if (!shouldReplaceChatTitle(chat, title)) {
			return false;
		}
		await ctx.db.patch(chat._id, {
			title,
			updatedAt: Date.now(),
		});
		return true;
	},
});

export const setChatSettings = mutation({
	args: {
		workspaceId: v.id("workspaces"),
		chatId: v.string(),
		nextChatSettings: chatSettingsValidator,
		settings: chatSettingsValidator,
	},
	returns: v.null(),
	handler: async (ctx, args) => {
		const ownerTokenIdentifier = await requireTokenIdentifier(ctx);
		await requireOwnedWorkspace(ctx, ownerTokenIdentifier, args.workspaceId);
		const chat = await getOwnedChatById(
			ctx,
			ownerTokenIdentifier,
			args.workspaceId,
			clampWhitespace(args.chatId),
		);

		if (!chat) {
			return null;
		}
		requireValidNoteChatSettings(chat.noteId, args.settings);

		await ctx.db.patch(chat._id, {
			...args.settings,
			updatedAt: Date.now(),
		});
		await upsertChatPreferences(
			ctx,
			ownerTokenIdentifier,
			args.nextChatSettings,
		);

		return null;
	},
});

export const setProject = mutation({
	args: {
		workspaceId: v.id("workspaces"),
		chatId: v.string(),
		projectId: v.union(v.id("projects"), v.null()),
	},
	returns: v.object({
		projectId: v.union(v.id("projects"), v.null()),
	}),
	handler: async (ctx, args) => {
		const ownerTokenIdentifier = await requireTokenIdentifier(ctx);
		await requireOwnedWorkspace(ctx, ownerTokenIdentifier, args.workspaceId);
		const chat = await getOwnedChatById(
			ctx,
			ownerTokenIdentifier,
			args.workspaceId,
			clampWhitespace(args.chatId),
		);
		if (!chat || chat.isArchived) {
			throw new ConvexError({
				code: "CHAT_NOT_FOUND",
				message: "Chat not found.",
			});
		}
		if (args.projectId !== null) {
			await requireOwnedProjectForOwner(
				ctx,
				args.projectId,
				ownerTokenIdentifier,
				args.workspaceId,
			);
		}
		requireValidNoteChatProject(chat.noteId, args.projectId);
		if (chat.projectId === args.projectId) {
			return { projectId: chat.projectId };
		}

		await ctx.db.patch(chat._id, {
			projectId: args.projectId,
			updatedAt: Date.now(),
		});
		await clearChatContextState(ctx, chat._id);

		return { projectId: args.projectId };
	},
});

export const moveToTrash = mutation({
	args: {
		workspaceId: v.id("workspaces"),
		chatId: v.string(),
	},
	returns: v.null(),
	handler: async (ctx, args) => {
		return await setOwnedChatArchiveState(ctx, args, "archived");
	},
});

export const restore = mutation({
	args: {
		workspaceId: v.id("workspaces"),
		chatId: v.string(),
	},
	returns: v.null(),
	handler: async (ctx, args) => {
		return await setOwnedChatArchiveState(ctx, args, "active");
	},
});

export const remove = mutation({
	args: {
		workspaceId: v.id("workspaces"),
		chatId: v.string(),
	},
	returns: v.null(),
	handler: async (ctx, args) => {
		const ownerTokenIdentifier = await requireTokenIdentifier(ctx);
		await requireOwnedWorkspace(ctx, ownerTokenIdentifier, args.workspaceId);
		const chat = await getOwnedChatById(
			ctx,
			ownerTokenIdentifier,
			args.workspaceId,
			args.chatId,
		);

		if (!chat) {
			return null;
		}

		await ctx.runMutation(internal.resourceRetirement.retireChat, {
			chatId: chat._id,
		});

		return null;
	},
});

export const removeAll = mutation({
	args: {
		workspaceId: v.id("workspaces"),
	},
	returns: removeAllChatsResultValidator,
	handler: async (ctx, args): Promise<RemoveAllChatsResult> => {
		const ownerTokenIdentifier = await requireTokenIdentifier(ctx);
		await requireOwnedWorkspace(ctx, ownerTokenIdentifier, args.workspaceId);
		const progress: { retiredCount: number; hasMore: boolean } =
			await ctx.runMutation(
				internal.resourceRetirement.retireChatsForWorkspace,
				{
					ownerTokenIdentifier,
					workspaceId: args.workspaceId,
				},
			);

		return {
			deletedCount: progress.retiredCount,
			hasMore: progress.hasMore,
		};
	},
});
