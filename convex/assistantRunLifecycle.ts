import { ConvexError } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import { requireOwnedWorkspace } from "./domain";

export const nonTerminalRunStatuses = [
	"running",
	"waiting_for_user",
	"stopping",
] as const;

export const isNonTerminalRun = (run: Doc<"assistantRuns">) =>
	nonTerminalRunStatuses.some((status) => status === run.status);

export const getOwnedActiveChatById = async (
	ctx: QueryCtx | MutationCtx,
	ownerTokenIdentifier: string,
	workspaceId: Id<"workspaces">,
	chatId: string,
) => {
	await requireOwnedWorkspace(ctx, ownerTokenIdentifier, workspaceId);
	const chat = await ctx.db
		.query("chats")
		.withIndex("by_ownerTokenIdentifier_and_workspaceId_and_chatId", (q) =>
			q
				.eq("ownerTokenIdentifier", ownerTokenIdentifier)
				.eq("workspaceId", workspaceId)
				.eq("chatId", chatId.trim()),
		)
		.unique();

	if (!chat || chat.isArchived) {
		return null;
	}

	return chat;
};

export const requireOwnedActiveChatAndRun = async (
	ctx: MutationCtx,
	args: {
		ownerTokenIdentifier: string;
		workspaceId: Id<"workspaces">;
		chatId: string;
		runId: Id<"assistantRuns">;
		runNotFoundMessage?: string;
	},
): Promise<{
	chat: Doc<"chats">;
	run: Doc<"assistantRuns">;
}> => {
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

	const run = await ctx.db.get(args.runId);
	if (
		!run ||
		run.ownerTokenIdentifier !== args.ownerTokenIdentifier ||
		run.workspaceId !== args.workspaceId ||
		run.chatId !== chat._id
	) {
		throw new ConvexError({
			code: "ASSISTANT_RUN_NOT_FOUND",
			message: args.runNotFoundMessage ?? "Assistant run not found.",
		});
	}

	return { chat, run };
};

export const requireOwnedRun = async (
	ctx: QueryCtx | MutationCtx,
	ownerTokenIdentifier: string,
	runId: Id<"assistantRuns">,
) => {
	const run = await ctx.db.get(runId);
	if (!run || run.ownerTokenIdentifier !== ownerTokenIdentifier) {
		throw new ConvexError({
			code: "ASSISTANT_RUN_NOT_FOUND",
			message: "Assistant run not found.",
		});
	}
	return run;
};

export const duplicateActiveRunsError = () =>
	new ConvexError({
		code: "ASSISTANT_RUN_INVARIANT_VIOLATION",
		message: "Chat has multiple active assistant runs.",
	});

/** The chat's single active run, failing closed when the invariant is broken. */
export const getActiveRunForChat = async (
	ctx: QueryCtx | MutationCtx,
	chatId: Id<"chats">,
) => {
	const runsByStatus = await Promise.all(
		nonTerminalRunStatuses.map((status) =>
			ctx.db
				.query("assistantRuns")
				.withIndex("by_chatId_and_status", (q) =>
					q.eq("chatId", chatId).eq("status", status),
				)
				.take(2),
		),
	);
	const runs = runsByStatus.flat();
	if (runs.length > 1) {
		throw duplicateActiveRunsError();
	}
	return runs[0] ?? null;
};
