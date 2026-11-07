import type { OptimisticLocalStore } from "convex/browser";
import type { FunctionArgs } from "convex/server";
import { api } from "../../../../../convex/_generated/api";
import type {
	Id,
	TableNames,
} from "../../../../../convex/_generated/dataModel";
import type {
	ThreadComment,
	ThreadDetail,
	ThreadSummary,
	ThreadView,
} from "./note-comments-utils";

/**
 * Optimistic local-store updates for note comment mutations. Each update
 * mirrors the server mutation's effect on `listThreads` and `getThread` so the
 * comments panel renders a sent comment instantly; Convex rolls the update back
 * on failure and replaces it with the server result on success.
 *
 * Updates may be replayed whenever server data changes while the mutation is in
 * flight, so every generated value (ids, timestamps) is passed in by the caller
 * and stays fixed for that mutation.
 */

const OPTIMISTIC_ID_PREFIX = "optimistic:";
// Mirrors the server's recent reply author cap in `convex/noteComments.ts`.
const MAX_REPLY_AUTHOR_NAMES = 3;

type CreateThreadArgs = FunctionArgs<typeof api.noteComments.createThread>;
type AddCommentArgs = FunctionArgs<typeof api.noteComments.addComment>;
type UpdateCommentArgs = FunctionArgs<typeof api.noteComments.updateComment>;
type NoteScope = Pick<CreateThreadArgs, "workspaceId" | "noteId">;

/** Temporary id for a document that exists only in the optimistic local store. */
export const createOptimisticId = <TableName extends TableNames>() =>
	`${OPTIMISTIC_ID_PREFIX}${crypto.randomUUID()}` as Id<TableName>;

/** Optimistic ids are not valid server ids and must never reach a query or mutation. */
export const isOptimisticId = (id: string) =>
	id.startsWith(OPTIMISTIC_ID_PREFIX);

const updateThreadLists = (
	localStore: OptimisticLocalStore,
	scope: NoteScope,
	update: (threads: ThreadSummary[], view: ThreadView) => ThreadSummary[],
) => {
	for (const { args, value } of localStore.getAllQueries(
		api.noteComments.listThreads,
	)) {
		if (
			value === undefined ||
			args.workspaceId !== scope.workspaceId ||
			args.noteId !== scope.noteId
		) {
			continue;
		}
		localStore.setQuery(
			api.noteComments.listThreads,
			args,
			update(value, args.view ?? "all"),
		);
	}
};

const updateThreadDetails = (
	localStore: OptimisticLocalStore,
	scope: NoteScope & { threadId: Id<"noteCommentThreads"> },
	update: (thread: ThreadDetail) => ThreadDetail,
) => {
	for (const { args, value } of localStore.getAllQueries(
		api.noteComments.getThread,
	)) {
		if (
			!value ||
			args.workspaceId !== scope.workspaceId ||
			args.noteId !== scope.noteId ||
			args.threadId !== scope.threadId
		) {
			continue;
		}
		localStore.setQuery(api.noteComments.getThread, args, update(value));
	}
};

export const insertOptimisticThread = (
	localStore: OptimisticLocalStore,
	args: CreateThreadArgs,
	{
		threadId,
		authorName,
		createdAt,
	}: {
		threadId: Id<"noteCommentThreads">;
		authorName: string;
		createdAt: number;
	},
) => {
	updateThreadLists(localStore, args, (threads, view) => {
		if (view === "resolved") {
			return threads;
		}

		const thread: ThreadSummary = {
			_id: threadId,
			_creationTime: createdAt,
			ownerTokenIdentifier: threads[0]?.ownerTokenIdentifier ?? "",
			workspaceId: args.workspaceId,
			noteId: args.noteId,
			createdByName: authorName,
			excerpt: args.excerpt.trim(),
			isResolved: false,
			isRead: false,
			isMutedReplies: false,
			commentCount: 1,
			replyAuthorNames: [],
			latestCommentPreview: args.body.trim(),
			latestCommentIsReply: false,
			createdAt,
			updatedAt: createdAt,
			lastCommentAt: createdAt,
		};
		return [thread, ...threads];
	});
};

export const appendOptimisticReply = (
	localStore: OptimisticLocalStore,
	args: AddCommentArgs,
	{
		commentId,
		authorName,
		createdAt,
	}: {
		commentId: Id<"noteComments">;
		authorName: string;
		createdAt: number;
	},
) => {
	const body = args.body.trim();
	const patchThread = <Thread extends ThreadSummary>(
		thread: Thread,
	): Thread => ({
		...thread,
		commentCount: thread.commentCount + 1,
		replyAuthorNames: [
			authorName,
			...thread.replyAuthorNames.filter((name) => name !== authorName),
		].slice(0, MAX_REPLY_AUTHOR_NAMES),
		latestCommentPreview: body,
		latestCommentIsReply: true,
		isResolved: false,
		isRead: false,
		readAt: undefined,
		resolvedAt: undefined,
		resolvedByName: undefined,
		updatedAt: createdAt,
		lastCommentAt: createdAt,
	});

	updateThreadDetails(localStore, args, (thread) => {
		const comment: ThreadComment = {
			_id: commentId,
			_creationTime: createdAt,
			threadId: args.threadId,
			parentCommentId: args.parentCommentId ?? thread.comments.at(-1)?._id,
			ownerTokenIdentifier: thread.ownerTokenIdentifier,
			workspaceId: args.workspaceId,
			noteId: args.noteId,
			authorName,
			body,
			createdAt,
			updatedAt: createdAt,
		};
		return { ...patchThread(thread), comments: [...thread.comments, comment] };
	});
	updateThreadLists(localStore, args, (threads) =>
		threads.map((thread) =>
			thread._id === args.threadId ? patchThread(thread) : thread,
		),
	);
};

export const applyOptimisticCommentEdit = (
	localStore: OptimisticLocalStore,
	args: UpdateCommentArgs,
	{ updatedAt }: { updatedAt: number },
) => {
	const body = args.body.trim();
	let isLatestComment = false;

	updateThreadDetails(localStore, args, (thread) => {
		isLatestComment = thread.comments.at(-1)?._id === args.commentId;
		return {
			...thread,
			comments: thread.comments.map((comment) =>
				comment._id === args.commentId
					? { ...comment, body, updatedAt }
					: comment,
			),
		};
	});

	if (!isLatestComment) {
		return;
	}

	updateThreadLists(localStore, args, (threads) =>
		threads.map((thread) =>
			thread._id === args.threadId
				? { ...thread, latestCommentPreview: body, updatedAt }
				: thread,
		),
	);
};
