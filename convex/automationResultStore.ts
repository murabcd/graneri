import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx, QueryCtx } from "./_generated/server";

/**
 * Result texts (up to 64K each) live apart from automation and run rows, which
 * lists, schedulers, and notification sweeps read frequently.
 */
const getRunResultRow = async (
	ctx: QueryCtx | MutationCtx,
	runId: Id<"automationRuns">,
) =>
	await ctx.db
		.query("automationRunResults")
		.withIndex("by_runId", (q) => q.eq("runId", runId))
		.unique();

const getObservedResultRow = async (
	ctx: QueryCtx | MutationCtx,
	automationId: Id<"automations">,
) =>
	await ctx.db
		.query("automationObservedResults")
		.withIndex("by_automationId", (q) => q.eq("automationId", automationId))
		.unique();

export const readAutomationRunResultText = async (
	ctx: QueryCtx | MutationCtx,
	run: Doc<"automationRuns">,
) =>
	(await getRunResultRow(ctx, run._id))?.resultText ?? run.resultText ?? null;

export const writeAutomationRunResultText = async (
	ctx: MutationCtx,
	runId: Id<"automationRuns">,
	resultText: string,
) => {
	const existing = await getRunResultRow(ctx, runId);
	if (existing) {
		if (existing.resultText !== resultText) {
			await ctx.db.patch(existing._id, { resultText });
		}
	} else {
		await ctx.db.insert("automationRunResults", { runId, resultText });
	}
	await ctx.db.patch(runId, { resultText: undefined });
};

export const deleteAutomationRunResult = async (
	ctx: MutationCtx,
	runId: Id<"automationRuns">,
) => {
	const existing = await getRunResultRow(ctx, runId);
	if (existing) {
		await ctx.db.delete(existing._id);
	}
};

export const readAutomationObservedResult = async (
	ctx: QueryCtx | MutationCtx,
	automation: Doc<"automations">,
) =>
	(await getObservedResultRow(ctx, automation._id))?.resultText ??
	automation.lastObservedResult ??
	null;

export const writeAutomationObservedResult = async (
	ctx: MutationCtx,
	automationId: Id<"automations">,
	resultText: string,
) => {
	const existing = await getObservedResultRow(ctx, automationId);
	if (existing) {
		await ctx.db.patch(existing._id, { resultText });
	} else {
		await ctx.db.insert("automationObservedResults", {
			automationId,
			resultText,
		});
	}
	await ctx.db.patch(automationId, { lastObservedResult: undefined });
};

export const deleteAutomationObservedResult = async (
	ctx: MutationCtx,
	automationId: Id<"automations">,
) => {
	const existing = await getObservedResultRow(ctx, automationId);
	if (existing) {
		await ctx.db.delete(existing._id);
	}
};
