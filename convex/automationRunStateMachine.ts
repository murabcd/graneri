import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import { getActiveRunForChat } from "./assistantRunLifecycle";
import { scheduleAutomationDelivery } from "./automationDeliveryScheduling";
import { hasAutomationCapacity } from "./automationLimits";
import {
	readAutomationObservedResult,
	readAutomationRunResultText,
	writeAutomationObservedResult,
	writeAutomationRunResultText,
} from "./automationResultStore";
import {
	type AutomationScheduleTarget,
	getAutomationScheduleStatus,
	setAutomationSchedule,
} from "./automationSchedule";
import { hydrateChatMessage } from "./chatMessageContent";

type RunIdentity = {
	automationId: Id<"automations">;
	runId: Id<"automationRuns">;
};

type ReserveAutomationRunArgs = {
	automationId: Id<"automations">;
	scheduledFor: number;
	reason: Doc<"automationRuns">["reason"];
};

const MAX_AUTOMATION_RESULT_LENGTH = 64_000;
/** Assistant runs settle or expire well within this window. */
const STALE_AUTOMATION_RUN_MS = 30 * 60 * 1000;
const USER_STOPPED_RUN_ERROR = "Stopped by user.";

type AutomationRunTransition =
	| { type: "stop"; error?: string }
	| {
			type: "complete";
			userMessageId: string;
			assistantMessageId: string;
			resultText?: string;
			resultSummary?: string;
			deliveryStatus?: "delivered" | "suppressed" | "unchanged";
			shouldStop?: boolean;
	  }
	| { type: "fail"; error: string };

const getAutomationChat = async (
	ctx: MutationCtx,
	automation: Doc<"automations">,
) =>
	await ctx.db
		.query("chats")
		.withIndex("by_ownerTokenIdentifier_and_workspaceId_and_chatId", (q) =>
			q
				.eq("ownerTokenIdentifier", automation.ownerTokenIdentifier)
				.eq("workspaceId", automation.workspaceId)
				.eq("chatId", automation.chatId),
		)
		.unique();

/** Whether a scheduled run is the occurrence an active definition registered. */
const isDueOccurrence = (
	automation: Doc<"automations">,
	scheduledFor: number,
) =>
	getAutomationScheduleStatus(automation).state === "active" &&
	automation.nextRunAt === scheduledFor;

/** Standalone runs each start a fresh chat; attached runs continue their chat. */
export const automationOwnsRunChat = (
	automation: Pick<Doc<"automations">, "destination">,
) => automation.destination === "standalone";

export const reserveAutomationRun = async (
	ctx: MutationCtx,
	args: ReserveAutomationRunArgs,
) => {
	const automation = await ctx.db.get(args.automationId);
	if (!automation) {
		return { status: "skipped" as const };
	}
	if (automation.activeRunId) {
		return {
			status: "already_running" as const,
			chatId: automation.chatId,
		};
	}

	if (
		args.reason === "scheduled" &&
		!isDueOccurrence(automation, args.scheduledFor)
	) {
		return { status: "skipped" as const };
	}

	const ownsRunChat = automationOwnsRunChat(automation);
	const chat = ownsRunChat ? null : await getAutomationChat(ctx, automation);
	if (!ownsRunChat && (!chat || chat.isArchived)) {
		// Appending would silently restore the chat while its automations stay
		// paused, so an attached run requires the chat to be active.
		if (args.reason === "scheduled") {
			await setAutomationSchedule(
				ctx,
				automation,
				{ state: "paused", pausedBy: "chat_archive" },
				Date.now(),
			);
		}
		return { status: "chat_unavailable" as const, chatId: automation.chatId };
	}
	if (chat && (await getActiveRunForChat(ctx, chat._id))) {
		return { status: "chat_busy" as const, chatId: automation.chatId };
	}

	const chatId = ownsRunChat ? createAutomationChatId() : automation.chatId;
	const now = Date.now();
	const runId = await ctx.db.insert("automationRuns", {
		automationId: automation._id,
		ownerTokenIdentifier: automation.ownerTokenIdentifier,
		workspaceId: automation.workspaceId,
		chatId,
		scheduledFor: args.scheduledFor,
		reason: args.reason,
		status: "running",
		error: undefined,
		startedAt: now,
		completedAt: undefined,
		userMessageId: undefined,
		assistantMessageId: undefined,
		assistantRunId: undefined,
		deliveryWorkflowId: undefined,
		resultSummary: undefined,
		deliveryStatus: undefined,
		isUnread: false,
		notificationSentAt: undefined,
		notificationLeaseToken: undefined,
		readAt: undefined,
		archivedAt: undefined,
		createdAt: now,
		updatedAt: now,
	});

	// A standalone automation points at its latest run chat. A scheduled start
	// consumed the registered function; a manual one leaves it registered.
	await ctx.db.patch(automation._id, {
		activeRunId: runId,
		chatId,
		lastRunAt: now,
		...(args.reason === "scheduled" && { scheduledFunctionId: undefined }),
		updatedAt: now,
	});

	return { status: "reserved" as const, automation, chat, chatId, runId };
};

export const syncAutomationRunFromAssistant = async (
	ctx: MutationCtx,
	assistantRunId: Id<"assistantRuns">,
) => {
	const automationRun = await ctx.db
		.query("automationRuns")
		.withIndex("by_assistantRunId", (q) =>
			q.eq("assistantRunId", assistantRunId),
		)
		.unique();
	if (automationRun?.status !== "running") {
		return { status: "ignored" as const };
	}
	const assistantRun = await ctx.db.get(assistantRunId);
	if (!assistantRun) {
		return await transitionAutomationRun(
			ctx,
			{
				automationId: automationRun.automationId,
				runId: automationRun._id,
			},
			{ type: "fail", error: "Assistant run was not found." },
		);
	}

	const identity = {
		automationId: automationRun.automationId,
		runId: automationRun._id,
	};
	switch (assistantRun.status) {
		case "completed":
			if (!automationRun.userMessageId || !automationRun.assistantMessageId) {
				return await transitionAutomationRun(ctx, identity, {
					type: "fail",
					error: "Automation run message identity was incomplete.",
				});
			}
			{
				const [automation, resultMessage] = await Promise.all([
					ctx.db.get(automationRun.automationId),
					ctx.db
						.query("chatMessages")
						.withIndex("by_chatId_and_messageId", (q) =>
							q
								.eq("chatId", assistantRun.chatId)
								.eq("messageId", automationRun.assistantMessageId ?? ""),
						)
						.unique(),
				]);
				if (!automation || !resultMessage) {
					return await transitionAutomationRun(ctx, identity, {
						type: "fail",
						error: "Automation result message was not found.",
					});
				}
				const resultText = truncateResult(
					(await hydrateChatMessage(ctx, resultMessage)).text.trim(),
				);
				const needsClassification =
					Boolean(automation.stopCondition) ||
					(automation.deliveryPolicy === "meaningful_change" &&
						automationRun.reason === "scheduled" &&
						Boolean(await readAutomationObservedResult(ctx, automation)));
				if (needsClassification) {
					await writeAutomationRunResultText(
						ctx,
						automationRun._id,
						resultText,
					);
					await ctx.db.patch(automationRun._id, { updatedAt: Date.now() });
					const refreshedRun = await ctx.db.get(automationRun._id);
					if (!refreshedRun) {
						return { status: "ignored" as const };
					}
					await scheduleAutomationDelivery(ctx, refreshedRun);
					return { status: "pending" as const };
				}
				return await transitionAutomationRun(ctx, identity, {
					type: "complete",
					userMessageId: automationRun.userMessageId,
					assistantMessageId: automationRun.assistantMessageId,
					resultText,
					resultSummary: summarizeResult(resultText),
					deliveryStatus:
						automationRun.reason === "scheduled" &&
						automation.deliveryPolicy === "failed_runs_only"
							? "suppressed"
							: "delivered",
				});
			}
		case "failed":
			return await transitionAutomationRun(ctx, identity, {
				type: "fail",
				error: assistantRun.errorText ?? "Assistant execution failed.",
			});
		case "stopped":
			return await transitionAutomationRun(ctx, identity, {
				type: "stop",
				error:
					assistantRun.stopReason === "superseded" ||
					assistantRun.stopReason === "cleanup_failed"
						? "The chat run ended before the automation finished."
						: USER_STOPPED_RUN_ERROR,
			});
		case "running":
		case "waiting_for_user":
		case "stopping":
			return { status: "pending" as const };
	}
};

export const getAutomationDeliveryContext = async (
	ctx: QueryCtx | MutationCtx,
	automationRunId: Id<"automationRuns">,
) => {
	const run = await ctx.db.get(automationRunId);
	if (run?.status !== "running") {
		return null;
	}
	const resultText = await readAutomationRunResultText(ctx, run);
	if (!resultText) {
		return null;
	}
	const automation = await ctx.db.get(run.automationId);
	if (!automation || automation.activeRunId !== run._id) {
		return null;
	}

	return {
		ownerTokenIdentifier: automation.ownerTokenIdentifier,
		title: automation.title,
		prompt: automation.prompt,
		previousResult: await readAutomationObservedResult(ctx, automation),
		resultText,
		stopCondition: automation.stopCondition ?? null,
	};
};

export const applyAutomationDeliveryDecision = async (
	ctx: MutationCtx,
	args: {
		automationRunId: Id<"automationRuns">;
		meaningfulChange: boolean;
		stopConditionMet: boolean;
		summary: string;
	},
) => {
	const run = await ctx.db.get(args.automationRunId);
	if (
		run?.status !== "running" ||
		!run.userMessageId ||
		!run.assistantMessageId
	) {
		return { status: "ignored" as const };
	}
	const resultText = await readAutomationRunResultText(ctx, run);
	if (!resultText) {
		return { status: "ignored" as const };
	}
	const automation = await ctx.db.get(run.automationId);
	if (!automation || automation.activeRunId !== run._id) {
		return { status: "ignored" as const };
	}
	const shouldDeliver =
		run.reason === "manual" ||
		automation.deliveryPolicy === "always" ||
		(automation.deliveryPolicy === "meaningful_change" &&
			args.meaningfulChange);

	return await transitionAutomationRun(
		ctx,
		{ automationId: automation._id, runId: run._id },
		{
			type: "complete",
			userMessageId: run.userMessageId,
			assistantMessageId: run.assistantMessageId,
			resultText,
			resultSummary: truncateError(args.summary),
			deliveryStatus: shouldDeliver
				? "delivered"
				: automation.deliveryPolicy === "failed_runs_only"
					? "suppressed"
					: "unchanged",
			shouldStop: Boolean(automation.stopCondition) && args.stopConditionMet,
		},
	);
};

export const failAutomationDelivery = async (
	ctx: MutationCtx,
	automationRunId: Id<"automationRuns">,
	error: string,
) => {
	const run = await ctx.db.get(automationRunId);
	if (!run) {
		return { status: "ignored" as const };
	}
	return await transitionAutomationRun(
		ctx,
		{ automationId: run.automationId, runId: run._id },
		{ type: "fail", error },
	);
};

/** The schedule a definition moves to when its active run ends, if any. */
const getScheduleTargetAfterRun = (
	automation: Doc<"automations">,
	run: Doc<"automationRuns">,
	now: number,
	shouldStop: boolean,
): AutomationScheduleTarget | null => {
	if (shouldStop) {
		return { state: "completed" };
	}
	return run.reason === "scheduled" &&
		isDueOccurrence(automation, run.scheduledFor)
		? { state: "active", from: Math.max(now, run.scheduledFor) }
		: null;
};

const truncateError = (error: string) =>
	error.length > 1_000 ? `${error.slice(0, 999).trimEnd()}…` : error;

const truncateResult = (resultText: string) =>
	resultText.length > MAX_AUTOMATION_RESULT_LENGTH
		? `${resultText.slice(0, MAX_AUTOMATION_RESULT_LENGTH - 1).trimEnd()}…`
		: resultText;

const summarizeResult = (resultText: string) =>
	resultText.length > 500
		? `${resultText.slice(0, 499).trimEnd()}…`
		: resultText;

export const transitionAutomationRun = async (
	ctx: MutationCtx,
	identity: RunIdentity,
	transition: AutomationRunTransition,
) => {
	const [automation, run] = await Promise.all([
		ctx.db.get(identity.automationId),
		ctx.db.get(identity.runId),
	]);

	if (
		!run ||
		run.automationId !== identity.automationId ||
		run.status !== "running"
	) {
		return { status: "ignored" as const };
	}

	const isActive = automation?.activeRunId === run._id;
	const now = Date.now();
	switch (transition.type) {
		case "stop":
			await ctx.db.patch(run._id, {
				status: "stopped",
				error: transition.error ?? USER_STOPPED_RUN_ERROR,
				completedAt: now,
				updatedAt: now,
			});
			break;
		case "complete": {
			const deliveryStatus = transition.deliveryStatus ?? "delivered";
			if (transition.resultText) {
				await writeAutomationRunResultText(ctx, run._id, transition.resultText);
			}
			await ctx.db.patch(run._id, {
				status: "completed",
				completedAt: now,
				userMessageId: transition.userMessageId,
				assistantMessageId: transition.assistantMessageId,
				resultSummary: transition.resultSummary,
				deliveryStatus,
				isUnread: deliveryStatus === "delivered",
				readAt: undefined,
				updatedAt: now,
			});
			break;
		}
		case "fail":
			await ctx.db.patch(run._id, {
				status: "failed",
				error: truncateError(transition.error),
				completedAt: now,
				deliveryStatus: "failed",
				isUnread: true,
				readAt: undefined,
				updatedAt: now,
			});
			break;
	}

	if (automation && isActive) {
		const scheduleTarget = getScheduleTargetAfterRun(
			automation,
			run,
			now,
			transition.type === "complete" && transition.shouldStop === true,
		);
		if (scheduleTarget) {
			await setAutomationSchedule(ctx, automation, scheduleTarget, now, {
				activeRunId: undefined,
			});
		} else {
			await ctx.db.patch(automation._id, {
				activeRunId: undefined,
				updatedAt: now,
			});
		}
		if (transition.type === "complete" && transition.resultText) {
			await writeAutomationObservedResult(
				ctx,
				automation._id,
				transition.resultText,
			);
		}
	}

	return { status: "transitioned" as const };
};

// Standalone run chats are ordinary results: archiving or deleting one leaves
// the schedule alone, so only chat-attached automations follow their chat.
const getChatAttachedAutomations = async (
	ctx: MutationCtx,
	ownerTokenIdentifier: string,
	workspaceId: Id<"workspaces">,
	chatId: string,
) =>
	(
		await ctx.db
			.query("automations")
			.withIndex("by_ownerTokenIdentifier_and_workspaceId_and_chatId", (q) =>
				q
					.eq("ownerTokenIdentifier", ownerTokenIdentifier)
					.eq("workspaceId", workspaceId)
					.eq("chatId", chatId),
			)
			.collect()
	).filter((automation) => !automationOwnsRunChat(automation));

export const pauseLinkedAutomationForChat = async (
	ctx: MutationCtx,
	ownerTokenIdentifier: string,
	workspaceId: Id<"workspaces">,
	chatId: string,
	now: number,
) => {
	const automations = await getChatAttachedAutomations(
		ctx,
		ownerTokenIdentifier,
		workspaceId,
		chatId,
	);

	for (const automation of automations) {
		if (getAutomationScheduleStatus(automation).state !== "active") {
			continue;
		}
		await setAutomationSchedule(
			ctx,
			automation,
			{ state: "paused", pausedBy: "chat_archive" },
			now,
		);
	}
};

/** Pauses caused by the chat's archive end with it; user pauses never do. */
const isPausedByChatArchive = (automation: Doc<"automations">) => {
	const schedule = getAutomationScheduleStatus(automation);
	return schedule.state === "paused" && schedule.pausedBy === "chat_archive";
};

/**
 * Resumes only definitions the chat's archive paused. Legacy paused rows carry
 * no reason, so they stay paused rather than risk resuming a user pause.
 */
export const resumeLinkedAutomationForChat = async (
	ctx: MutationCtx,
	ownerTokenIdentifier: string,
	workspaceId: Id<"workspaces">,
	chatId: string,
	now: number,
) => {
	const automations = await getChatAttachedAutomations(
		ctx,
		ownerTokenIdentifier,
		workspaceId,
		chatId,
	);

	for (const automation of automations) {
		if (!isPausedByChatArchive(automation)) {
			continue;
		}
		if (
			!(await hasAutomationCapacity(ctx, ownerTokenIdentifier, workspaceId))
		) {
			continue;
		}
		await setAutomationSchedule(
			ctx,
			automation,
			{ state: "active", from: now },
			now,
		);
	}
};

export const createAutomationChatId = () =>
	`automation-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;

/**
 * A retired chat hands its attached definitions to fresh standalone result
 * chats. Active and completed definitions keep their state and user pauses
 * are preserved. A pause caused by the chat's archive ends with the chat, so
 * that definition resumes when workspace capacity allows and otherwise stays
 * paused as a user-visible pause. An active run settles through its assistant
 * run when chat retirement supersedes it.
 */
export const moveLinkedAutomationToFreshChat = async (
	ctx: MutationCtx,
	ownerTokenIdentifier: string,
	workspaceId: Id<"workspaces">,
	chatId: string,
	projectId: Id<"projects"> | null,
	now: number,
) => {
	const automations = await getChatAttachedAutomations(
		ctx,
		ownerTokenIdentifier,
		workspaceId,
		chatId,
	);

	for (const automation of automations) {
		const resumes =
			isPausedByChatArchive(automation) &&
			(await hasAutomationCapacity(ctx, ownerTokenIdentifier, workspaceId));
		const { state } = getAutomationScheduleStatus(automation);
		const target: AutomationScheduleTarget =
			state === "completed"
				? { state: "completed" }
				: state === "paused" && !resumes
					? { state: "paused", pausedBy: "user" }
					: { state: "active", from: now };
		await setAutomationSchedule(ctx, automation, target, now, {
			chatId: createAutomationChatId(),
			destination: "standalone",
			projectId,
		});
	}
};

/**
 * Settles a run that has stayed `running` past the time any assistant run
 * takes to finish or expire. Runs paused on a user decision stay pending.
 */
export const reconcileStaleAutomationRun = async (
	ctx: MutationCtx,
	run: Doc<"automationRuns">,
	now: number,
) => {
	const identity = { automationId: run.automationId, runId: run._id };
	if (!run.assistantRunId) {
		return await transitionAutomationRun(ctx, identity, {
			type: "fail",
			error: "Automation run did not start.",
		});
	}
	const assistantRun = await ctx.db.get(run.assistantRunId);
	const isDeliveryPending =
		assistantRun?.status === "completed" && run.deliveryWorkflowId;
	if (!isDeliveryPending) {
		return await syncAutomationRunFromAssistant(ctx, run.assistantRunId);
	}
	if (run.updatedAt > now - STALE_AUTOMATION_RUN_MS) {
		return { status: "pending" as const };
	}
	return await failAutomationDelivery(
		ctx,
		run._id,
		"Automation delivery did not finish.",
	);
};

export const getStaleAutomationRunCutoff = (now: number) =>
	now - STALE_AUTOMATION_RUN_MS;
