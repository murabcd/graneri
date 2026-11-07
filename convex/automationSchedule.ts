import { getNextAutomationRunAt } from "@workspace/ai/automation-schedule";
import type { WithoutSystemFields } from "convex/server";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx } from "./_generated/server";

type AutomationScheduleState = Pick<
	Doc<"automations">,
	"isPaused" | "isCompleted" | "pausedBy" | "nextRunAt" | "scheduledFunctionId"
>;

type AutomationDefinitionPatch = Partial<
	Omit<
		WithoutSystemFields<Doc<"automations">>,
		keyof AutomationScheduleState | "updatedAt"
	>
>;

type ScheduledAutomation = Pick<
	Doc<"automations">,
	"_id" | "schedule" | "scheduledFunctionId"
>;

export type AutomationPauseReason = NonNullable<Doc<"automations">["pausedBy"]>;

export type AutomationScheduleTarget =
	| { state: "active"; from: number }
	| { state: "paused"; pausedBy: AutomationPauseReason }
	| { state: "completed" };

/** The schedule state a stored definition is in; legacy paused rows carry no reason. */
export type AutomationScheduleStatus =
	| { state: "active" }
	| { state: "paused"; pausedBy: AutomationPauseReason | undefined }
	| { state: "completed" };

/**
 * The only reader of the stored schedule flags. Completion wins over the pause
 * flag because legacy definitions completed with `isPaused: false`.
 */
export const getAutomationScheduleStatus = (
	automation: Pick<Doc<"automations">, "isPaused" | "isCompleted" | "pausedBy">,
): AutomationScheduleStatus => {
	if (automation.isCompleted) {
		return { state: "completed" };
	}
	return automation.isPaused
		? { state: "paused", pausedBy: automation.pausedBy }
		: { state: "active" };
};

/**
 * Schedule fields for a definition inserted before its first run is
 * registered; the inserting mutation moves it to its real state.
 */
export const unregisteredAutomationSchedule: AutomationScheduleState = {
	isPaused: true,
	isCompleted: false,
	pausedBy: "user",
	nextRunAt: undefined,
	scheduledFunctionId: undefined,
};

const cancelAutomationSchedule = async (
	ctx: MutationCtx,
	scheduledFunctionId: Id<"_scheduled_functions"> | undefined,
) => {
	if (!scheduledFunctionId) {
		return;
	}

	try {
		await ctx.scheduler.cancel(scheduledFunctionId);
	} catch (error) {
		console.warn("Failed to cancel automation scheduled function", error);
	}
};

const scheduleAutomationRun = async (
	ctx: MutationCtx,
	automationId: Id<"automations">,
	nextRunAt: number,
) =>
	await ctx.scheduler.runAt(nextRunAt, internal.automations.startScheduledRun, {
		automationId,
		scheduledFor: nextRunAt,
	});

const completedSchedule: AutomationScheduleState = {
	isPaused: true,
	isCompleted: true,
	pausedBy: undefined,
	nextRunAt: undefined,
	scheduledFunctionId: undefined,
};

/**
 * The only producer of an automation's schedule fields. It cancels any
 * registered run and returns the complete field set for the target, so a
 * definition is always exactly one of:
 * - active: unpaused and not completed, with a registered future run;
 * - paused: paused for a recorded reason, with no registered run;
 * - completed: paused and completed, with no registered run.
 * An active target whose schedule has no future run resolves to completed.
 */
const resolveAutomationSchedule = async (
	ctx: MutationCtx,
	automation: ScheduledAutomation,
	target: AutomationScheduleTarget,
): Promise<AutomationScheduleState> => {
	await cancelAutomationSchedule(ctx, automation.scheduledFunctionId);
	switch (target.state) {
		case "active": {
			const nextRunAt = getNextAutomationRunAt({
				from: target.from,
				schedule: automation.schedule,
			});
			if (nextRunAt === null) {
				return completedSchedule;
			}
			return {
				isPaused: false,
				isCompleted: false,
				pausedBy: undefined,
				nextRunAt,
				scheduledFunctionId: await scheduleAutomationRun(
					ctx,
					automation._id,
					nextRunAt,
				),
			};
		}
		case "paused":
			return {
				isPaused: true,
				isCompleted: false,
				pausedBy: target.pausedBy,
				nextRunAt: undefined,
				scheduledFunctionId: undefined,
			};
		case "completed":
			return completedSchedule;
	}
};

/**
 * Moves a definition to a schedule state in one patch together with any other
 * definition fields that change alongside it.
 */
export const setAutomationSchedule = async (
	ctx: MutationCtx,
	automation: ScheduledAutomation,
	target: AutomationScheduleTarget,
	now: number,
	fields: AutomationDefinitionPatch = {},
) => {
	const schedule = await resolveAutomationSchedule(ctx, automation, target);
	await ctx.db.patch(automation._id, {
		...fields,
		...schedule,
		updatedAt: now,
	});
	return schedule;
};

/** Registered-run cleanup for a definition that is about to be deleted. */
export const releaseAutomationSchedule = async (
	ctx: MutationCtx,
	automation: Pick<Doc<"automations">, "scheduledFunctionId">,
) => {
	await cancelAutomationSchedule(ctx, automation.scheduledFunctionId);
};

/**
 * Re-registers the due occurrence of an active definition whose scheduled
 * function was lost, keeping `nextRunAt` so the occurrence is not skipped.
 */
export const reregisterDueAutomationRun = async (
	ctx: MutationCtx,
	automation: Doc<"automations">,
	now: number,
) => {
	if (
		getAutomationScheduleStatus(automation).state !== "active" ||
		automation.nextRunAt === undefined
	) {
		return false;
	}
	await cancelAutomationSchedule(ctx, automation.scheduledFunctionId);
	const scheduledFunctionId = await ctx.scheduler.runAfter(
		0,
		internal.automations.startScheduledRun,
		{ automationId: automation._id, scheduledFor: automation.nextRunAt },
	);
	await ctx.db.patch(automation._id, { scheduledFunctionId, updatedAt: now });
	return true;
};
