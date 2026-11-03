import { paginationOptsValidator } from "convex/server";
import { type Infer, v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc } from "./_generated/dataModel";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import { internalMutation, internalQuery } from "./_generated/server";
import { getAssistantRunJobPayloadKey } from "./assistantRunJobState";
import {
	writeAutomationObservedResult,
	writeAutomationRunResultText,
} from "./automationResultStore";
import { writeChatPayload } from "./chatPayloads";
import { writePersistedNoteContent } from "./noteDocument";

/**
 * Moves large legacy fields into their side tables. New writes already use the
 * side tables and clear the legacy field in the same transaction, so a document
 * that still holds a legacy value never has a newer side-table row.
 *
 * Run `documentSplitMigration:start`, then `verify` per table until every page
 * reports zero legacy documents. Remove this module and the legacy schema
 * fields once production verifies clean.
 */
const MIGRATION_BATCH_SIZE = 5;

const migrationTableValidator = v.union(
	v.literal("noteDocuments"),
	v.literal("noteRevisions"),
	v.literal("assistantRunJobs"),
	v.literal("automations"),
	v.literal("automationRuns"),
);
type MigrationTable = Infer<typeof migrationTableValidator>;

type TableMigration<T extends MigrationTable> = {
	hasLegacyField: (document: Doc<T>) => boolean;
	migrate: (ctx: MutationCtx, document: Doc<T>) => Promise<void>;
};

const TABLE_MIGRATIONS: { [T in MigrationTable]: TableMigration<T> } = {
	noteDocuments: {
		hasLegacyField: (document) => document.content !== undefined,
		migrate: async (ctx, document) => {
			if (document.content === undefined) return;
			await writePersistedNoteContent(ctx, document.noteId, document.content);
			await ctx.db.patch(document._id, { content: undefined });
		},
	},
	noteRevisions: {
		hasLegacyField: (revision) =>
			revision.content !== undefined || revision.searchableText !== undefined,
		migrate: async (ctx, revision) => {
			if (
				revision.content === undefined ||
				revision.searchableText === undefined
			) {
				throw new Error(`Note revision ${revision._id} has a partial body.`);
			}
			await ctx.db.insert("noteRevisionContents", {
				revisionId: revision._id,
				content: revision.content,
				searchableText: revision.searchableText,
			});
			await ctx.db.patch(revision._id, {
				content: undefined,
				searchableText: undefined,
			});
		},
	},
	assistantRunJobs: {
		hasLegacyField: (runJob) => runJob.job.instructions !== undefined,
		migrate: async (ctx, runJob) => {
			const { instructions: legacyInstructions, ...job } = runJob.job;
			if (legacyInstructions === undefined) return;
			const instructions = await writeChatPayload(
				ctx,
				getAssistantRunJobPayloadKey(runJob.runId, "instructions"),
				legacyInstructions,
			);
			await ctx.db.patch(runJob._id, { job, instructions });
		},
	},
	automations: {
		hasLegacyField: (automation) => automation.lastObservedResult !== undefined,
		migrate: async (ctx, automation) => {
			if (automation.lastObservedResult === undefined) return;
			await writeAutomationObservedResult(
				ctx,
				automation._id,
				automation.lastObservedResult,
			);
		},
	},
	automationRuns: {
		hasLegacyField: (run) => run.resultText !== undefined,
		migrate: async (ctx, run) => {
			if (run.resultText === undefined) return;
			await writeAutomationRunResultText(ctx, run._id, run.resultText);
		},
	},
};

const migratePage = async <T extends MigrationTable>(
	ctx: MutationCtx,
	table: T,
	paginationOpts: Infer<typeof paginationOptsValidator>,
) => {
	const migration: TableMigration<T> = TABLE_MIGRATIONS[table];
	const page = await ctx.db.query(table).paginate(paginationOpts);
	let migratedCount = 0;
	for (const document of page.page) {
		if (migration.hasLegacyField(document)) {
			await migration.migrate(ctx, document);
			migratedCount += 1;
		}
	}
	return { page, migratedCount };
};

const countLegacyPage = async <T extends MigrationTable>(
	ctx: QueryCtx,
	table: T,
	paginationOpts: Infer<typeof paginationOptsValidator>,
) => {
	const migration: TableMigration<T> = TABLE_MIGRATIONS[table];
	const page = await ctx.db.query(table).paginate(paginationOpts);
	return {
		page,
		legacyCount: page.page.filter((document) =>
			migration.hasLegacyField(document),
		).length,
	};
};

export const start = internalMutation({
	args: {},
	returns: v.null(),
	handler: async (ctx) => {
		for (const table of Object.keys(TABLE_MIGRATIONS) as MigrationTable[]) {
			await ctx.scheduler.runAfter(
				0,
				internal.documentSplitMigration.backfill,
				{
					table,
					paginationOpts: { cursor: null, numItems: MIGRATION_BATCH_SIZE },
				},
			);
		}
		return null;
	},
});

export const backfill = internalMutation({
	args: {
		table: migrationTableValidator,
		paginationOpts: paginationOptsValidator,
	},
	returns: v.object({
		isDone: v.boolean(),
		migratedCount: v.number(),
		scannedCount: v.number(),
	}),
	handler: async (ctx, args) => {
		const { page, migratedCount } = await migratePage(
			ctx,
			args.table,
			args.paginationOpts,
		);
		if (!page.isDone) {
			await ctx.scheduler.runAfter(
				0,
				internal.documentSplitMigration.backfill,
				{
					table: args.table,
					paginationOpts: {
						cursor: page.continueCursor,
						numItems: MIGRATION_BATCH_SIZE,
					},
				},
			);
		}
		return {
			isDone: page.isDone,
			migratedCount,
			scannedCount: page.page.length,
		};
	},
});

export const verify = internalQuery({
	args: {
		table: migrationTableValidator,
		paginationOpts: paginationOptsValidator,
	},
	returns: v.object({
		continueCursor: v.string(),
		isDone: v.boolean(),
		legacyCount: v.number(),
		scannedCount: v.number(),
	}),
	handler: async (ctx, args) => {
		const result = await countLegacyPage(ctx, args.table, args.paginationOpts);
		return {
			continueCursor: result.page.continueCursor,
			isDone: result.page.isDone,
			legacyCount: result.legacyCount,
			scannedCount: result.page.page.length,
		};
	},
});
