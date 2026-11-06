import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx, QueryCtx } from "./_generated/server";

const getNoteRevisionContent = async (
	ctx: QueryCtx | MutationCtx,
	revisionId: Id<"noteRevisions">,
) =>
	await ctx.db
		.query("noteRevisionContents")
		.withIndex("by_revisionId", (query) => query.eq("revisionId", revisionId))
		.unique();

/** Revision bodies live apart from the metadata rows that lists and pruning scan. */
export const requireNoteRevisionContent = async (
	ctx: QueryCtx | MutationCtx,
	revision: Doc<"noteRevisions">,
) => {
	const row = await getNoteRevisionContent(ctx, revision._id);
	if (!row) {
		throw new Error("Note revision content is unavailable.");
	}
	return { content: row.content, searchableText: row.searchableText };
};

export const deleteNoteRevisionContent = async (
	ctx: MutationCtx,
	revisionId: Id<"noteRevisions">,
) => {
	const row = await getNoteRevisionContent(ctx, revisionId);
	if (row) {
		await ctx.db.delete(row._id);
	}
};
