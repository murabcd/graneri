import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx } from "./_generated/server";
import {
	deleteAutomationObservedResult,
	deleteAutomationRunResult,
} from "./automationResultStore";
import { stopAutomationRun } from "./automationRunOrchestration";
import { releaseAutomationSchedule } from "./automationSchedule";

const DELETE_RUNS_BATCH_SIZE = 50;

const deleteAutomationRun = async (
	ctx: MutationCtx,
	runId: Id<"automationRuns">,
) => {
	await deleteAutomationRunResult(ctx, runId);
	await ctx.db.delete(runId);
};
const DELETE_AUTOMATIONS_BATCH_SIZE = 50;

/**
 * Deletes one definition: stops its active run first (which may register the
 * next occurrence), then releases whatever schedule remains. Run rows are
 * removed separately by the caller's run cleanup.
 */
export const deleteAutomationDefinition = async (
	ctx: MutationCtx,
	automation: Doc<"automations">,
) => {
	if (automation.activeRunId) {
		await stopAutomationRun(ctx, {
			automationId: automation._id,
			runId: automation.activeRunId,
		});
	}
	const current = await ctx.db.get(automation._id);
	if (current) {
		await releaseAutomationSchedule(ctx, current);
	}
	await deleteAutomationObservedResult(ctx, automation._id);
	await ctx.db.delete(automation._id);
};

export const removeOrphanedAutomationRuns = async (
	ctx: MutationCtx,
	automationId: Id<"automations">,
) => {
	if (await ctx.db.get(automationId)) {
		return { deletedCount: 0, hasMore: false };
	}

	const runs = await ctx.db
		.query("automationRuns")
		.withIndex("by_automationId_and_scheduledFor", (q) =>
			q.eq("automationId", automationId),
		)
		.take(DELETE_RUNS_BATCH_SIZE);
	await Promise.all(runs.map((run) => deleteAutomationRun(ctx, run._id)));
	const hasMore = runs.length === DELETE_RUNS_BATCH_SIZE;

	if (hasMore) {
		await ctx.scheduler.runAfter(0, internal.automations.removeOrphanedRuns, {
			automationId,
		});
	}

	return { deletedCount: runs.length, hasMore };
};

/**
 * Deletes definitions first so each stops its own active run, then removes
 * the owner's remaining run rows in bounded batches.
 */
export const removeAllAutomationsForOwner = async (
	ctx: MutationCtx,
	ownerTokenIdentifier: string,
) => {
	const automations = await ctx.db
		.query("automations")
		.withIndex("by_ownerTokenIdentifier_and_workspaceId_and_createdAt", (q) =>
			q.eq("ownerTokenIdentifier", ownerTokenIdentifier),
		)
		.take(DELETE_AUTOMATIONS_BATCH_SIZE);
	for (const automation of automations) {
		await deleteAutomationDefinition(ctx, automation);
	}

	const runs =
		automations.length === DELETE_AUTOMATIONS_BATCH_SIZE
			? []
			: await ctx.db
					.query("automationRuns")
					.withIndex(
						"by_ownerTokenIdentifier_and_workspaceId_and_createdAt",
						(q) => q.eq("ownerTokenIdentifier", ownerTokenIdentifier),
					)
					.take(DELETE_RUNS_BATCH_SIZE);
	await Promise.all(runs.map((run) => deleteAutomationRun(ctx, run._id)));

	if (
		automations.length === DELETE_AUTOMATIONS_BATCH_SIZE ||
		runs.length === DELETE_RUNS_BATCH_SIZE
	) {
		await ctx.scheduler.runAfter(0, internal.automations.removeAllForOwner, {
			ownerTokenIdentifier,
		});
	}
};
