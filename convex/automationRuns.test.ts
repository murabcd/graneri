import workflowTest from "@convex-dev/workflow/test";
import { CHAT_MODE } from "@workspace/ai/chat-mode";
import { DEFAULT_CHAT_SETTINGS } from "@workspace/ai/chat-settings";
import {
	DEFAULT_CHAT_MODEL_ID,
	GPT_6_ASTRA_MODEL_ID,
	GPT_6_LUNA_MODEL_ID,
} from "@workspace/ai/models";
import { convexTest } from "convex-test";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { readAssistantRunJob } from "./assistantRunJobState";
import { supersedeActiveRunForChat } from "./assistantRunStateMachine";
import {
	readAutomationObservedResult,
	readAutomationRunResultText,
	writeAutomationObservedResult,
	writeAutomationRunResultText,
} from "./automationResultStore";
import {
	failAutomationDelivery,
	syncAutomationRunFromAssistant,
} from "./automationRunStateMachine";
import type { ChatSettings } from "./chatSettingsModel";
import schema from "./schema";
import { modules } from "./test.setup";

const ownerIdentity = {
	issuer: "https://graneri.test",
	subject: "owner-subject",
	tokenIdentifier: "test|owner",
	name: "Owner",
	email: "owner@example.com",
};

const schedule = {
	kind: "recurring" as const,
	rrule: "FREQ=DAILY",
	startsAt: "2020-01-01T09:00:00",
	timezone: "UTC",
};

beforeEach(() => {
	vi.useFakeTimers();
	vi.setSystemTime(new Date("2026-07-19T08:00:00Z"));
});

afterEach(() => {
	vi.useRealTimers();
});

const createFixture = async () => {
	const t = convexTest(schema, modules);
	workflowTest.register(t);
	const asOwner = t.withIdentity(ownerIdentity);
	const workspaceId = await t.run(async (ctx) =>
		ctx.db.insert("workspaces", {
			ownerTokenIdentifier: ownerIdentity.tokenIdentifier,
			name: "Workspace",
			normalizedName: "workspace",
			createdAt: Date.now(),
			updatedAt: Date.now(),
		}),
	);
	return { asOwner, t, workspaceId };
};

type Fixture = Awaited<ReturnType<typeof createFixture>>;

const createAutomation = async (
	fixture: Fixture,
	options: {
		title?: string;
		prompt?: string;
		projectId?: Id<"projects"> | null;
		deliveryPolicy?: "always" | "failed_runs_only" | "meaningful_change";
		stopCondition?: string;
	} = {},
) =>
	await fixture.asOwner.mutation(api.automations.create, {
		projectId: options.projectId ?? null,
		workspaceId: fixture.workspaceId,
		title: options.title ?? "Daily review",
		prompt: options.prompt ?? "Review the workspace.",
		model: DEFAULT_CHAT_MODEL_ID,
		reasoningEffort: "medium",
		serviceTier: "auto",
		webSearchEnabled: false,
		appsEnabled: true,
		appSources: [],
		destination: "standalone",
		deliveryPolicy: options.deliveryPolicy ?? "always",
		stopCondition: options.stopCondition,
		schedule,
		target: { kind: "workspace" },
	});

const readAutomationRuntime = async (
	fixture: Fixture,
	automationId: Awaited<ReturnType<typeof createAutomation>>["id"],
) =>
	await fixture.t.run(async (ctx) => {
		const run = await ctx.db
			.query("automationRuns")
			.withIndex("by_automationId_and_scheduledFor", (q) =>
				q.eq("automationId", automationId),
			)
			.first();
		const assistantRunId = run?.assistantRunId;
		const assistantRun = assistantRunId
			? await ctx.db.get(assistantRunId)
			: null;
		const chat = assistantRun ? await ctx.db.get(assistantRun.chatId) : null;
		const runJob = assistantRunId
			? await ctx.db
					.query("assistantRunJobs")
					.withIndex("by_runId", (q) => q.eq("runId", assistantRunId))
					.unique()
			: null;
		const job = runJob
			? { ...runJob, job: await readAssistantRunJob(ctx, runJob) }
			: null;

		return { assistantRun, chat, job };
	});

const insertActiveAutomations = async (fixture: Fixture, count: number) =>
	await fixture.t.run(async (ctx) => {
		const now = Date.now();
		for (let index = 0; index < count; index += 1) {
			await ctx.db.insert("automations", {
				projectId: null,
				ownerTokenIdentifier: ownerIdentity.tokenIdentifier,
				workspaceId: fixture.workspaceId,
				title: `Active ${index + 1}`,
				authorName: "Owner",
				prompt: "Review the workspace.",
				model: DEFAULT_CHAT_MODEL_ID,
				reasoningEffort: "medium",
				serviceTier: "auto",
				webSearchEnabled: false,
				appsEnabled: true,
				appSources: [],
				destination: "standalone",
				deliveryPolicy: "always",
				schedule,
				targetKind: "workspace",
				targetLabel: "Workspace",
				chatId: `active-automation-${index + 1}`,
				isPaused: false,
				isCompleted: false,
				nextRunAt: now + 60_000,
				createdAt: now,
				updatedAt: now,
			});
		}
	});

const insertPendingScheduledResult = async (
	fixture: Fixture,
	automation: Awaited<ReturnType<typeof createAutomation>>,
	resultText: string,
) =>
	await fixture.t.run(async (ctx) => {
		const scheduledFor = automation.nextRunAt;
		if (scheduledFor === null) {
			throw new Error("Expected a scheduled automation.");
		}
		const now = Date.now();
		const runId = await ctx.db.insert("automationRuns", {
			automationId: automation.id,
			ownerTokenIdentifier: ownerIdentity.tokenIdentifier,
			workspaceId: fixture.workspaceId,
			chatId: automation.chatId,
			scheduledFor,
			reason: "scheduled",
			status: "running",
			startedAt: now,
			userMessageId: `user-${String(automation.id)}`,
			assistantMessageId: `assistant-${String(automation.id)}`,
			isUnread: false,
			createdAt: now,
			updatedAt: now,
		});
		await writeAutomationRunResultText(ctx, runId, resultText);
		await writeAutomationObservedResult(ctx, automation.id, "Previous result");
		await ctx.db.patch(automation.id, { activeRunId: runId });
		return runId;
	});

const completeScheduledAssistantRun = async (
	fixture: Fixture,
	automation: Awaited<ReturnType<typeof createAutomation>>,
	resultText: string,
) => {
	const scheduledFor = automation.nextRunAt;
	if (scheduledFor === null) {
		throw new Error("Expected a scheduled automation.");
	}
	await fixture.t.mutation(internal.automations.startScheduledRun, {
		automationId: automation.id,
		scheduledFor,
	});
	const run = await fixture.t.run(async (ctx) => {
		const savedAutomation = await ctx.db.get(automation.id);
		return savedAutomation?.activeRunId
			? await ctx.db.get(savedAutomation.activeRunId)
			: null;
	});
	if (!run?.assistantRunId || !run.assistantMessageId) {
		throw new Error("Expected a durable automation assistant run.");
	}
	const assistantRunId = run.assistantRunId;

	await fixture.t.mutation(
		internal.assistantRunBackgroundState.checkpointStep,
		{
			runId: assistantRunId,
			assistantMessageId: run.assistantMessageId,
			stepIndex: 0,
			text: resultText,
			partsJson: JSON.stringify([{ type: "text", text: resultText }]),
			outcome: "completed",
			usage: { inputTokens: 10, outputTokens: 3, totalTokens: 13 },
		},
	);
	await fixture.t.mutation(
		internal.assistantRunBackgroundState.applyStepOutcome,
		{
			runId: assistantRunId,
			assistantMessageId: run.assistantMessageId,
			stepIndex: 0,
		},
	);
	await fixture.t.run(
		async (ctx) => await syncAutomationRunFromAssistant(ctx, assistantRunId),
	);

	return run;
};

test("automation delivery suppresses unchanged monitoring results", async () => {
	const fixture = await createFixture();
	const automation = await createAutomation(fixture, {
		deliveryPolicy: "meaningful_change",
	});
	const runId = await insertPendingScheduledResult(
		fixture,
		automation,
		"The result is unchanged.",
	);

	await fixture.t.mutation(internal.automations.applyDeliveryDecision, {
		automationRunId: runId,
		meaningfulChange: false,
		stopConditionMet: false,
		summary: "No material change.",
	});

	const run = await fixture.t.run(async (ctx) => await ctx.db.get(runId));
	expect(run).toMatchObject({
		status: "completed",
		deliveryStatus: "unchanged",
		isUnread: false,
		resultSummary: "No material change.",
	});
});

test("automation delivery publishes meaningful results and honors stop conditions", async () => {
	const fixture = await createFixture();
	const automation = await createAutomation(fixture, {
		deliveryPolicy: "meaningful_change",
		stopCondition: "Stop when the issue is resolved.",
	});
	const runId = await insertPendingScheduledResult(
		fixture,
		automation,
		"The issue was resolved.",
	);

	await fixture.t.mutation(internal.automations.applyDeliveryDecision, {
		automationRunId: runId,
		meaningfulChange: true,
		stopConditionMet: true,
		summary: "The issue was resolved.",
	});

	const rows = await fixture.t.run(async (ctx) => ({
		automation: await ctx.db.get(automation.id),
		run: await ctx.db.get(runId),
	}));
	expect(rows.run).toMatchObject({
		status: "completed",
		deliveryStatus: "delivered",
		isUnread: true,
	});
	expect(rows.automation).toMatchObject({ isCompleted: true });
	expect(rows.automation).not.toHaveProperty("nextRunAt");
});

test("failed-only delivery suppresses successful scheduled results", async () => {
	const fixture = await createFixture();
	const automation = await createAutomation(fixture, {
		deliveryPolicy: "failed_runs_only",
	});
	const run = await completeScheduledAssistantRun(
		fixture,
		automation,
		"The scheduled task succeeded.",
	);

	const storedRun = await fixture.t.run(
		async (ctx) => await ctx.db.get(run._id),
	);
	expect(storedRun).toMatchObject({
		status: "completed",
		deliveryStatus: "suppressed",
		isUnread: false,
		resultSummary: "The scheduled task succeeded.",
	});
	expect(
		await fixture.asOwner.query(api.automationRuns.pendingNotificationSignal, {
			workspaceId: fixture.workspaceId,
		}),
	).toBeNull();
});

test("failed-only delivery publishes failed scheduled results", async () => {
	const fixture = await createFixture();
	const automation = await createAutomation(fixture, {
		deliveryPolicy: "failed_runs_only",
	});
	const runId = await insertPendingScheduledResult(
		fixture,
		automation,
		"The scheduled task failed.",
	);

	await fixture.t.run(
		async (ctx) =>
			await failAutomationDelivery(ctx, runId, "The scheduled task failed."),
	);

	const storedRun = await fixture.t.run(async (ctx) => await ctx.db.get(runId));
	expect(storedRun).toMatchObject({
		status: "failed",
		deliveryStatus: "failed",
		isUnread: true,
		error: "The scheduled task failed.",
	});
	expect(
		await fixture.asOwner.query(api.automationRuns.pendingNotificationSignal, {
			workspaceId: fixture.workspaceId,
		}),
	).toBe(runId);
});

test("scheduled results are acknowledged only after native notification delivery", async () => {
	const fixture = await createFixture();
	const automation = await createAutomation(fixture);
	const runId = await insertPendingScheduledResult(
		fixture,
		automation,
		"A scheduled result.",
	);
	await fixture.t.mutation(internal.automations.applyDeliveryDecision, {
		automationRunId: runId,
		meaningfulChange: true,
		stopConditionMet: false,
		summary: "A scheduled result.",
	});

	expect(
		await fixture.asOwner.query(api.automationRuns.pendingNotificationSignal, {
			workspaceId: fixture.workspaceId,
		}),
	).toBe(runId);
	const firstLease = await fixture.asOwner.mutation(
		api.automationRuns.leaseNotifications,
		{ workspaceId: fixture.workspaceId },
	);
	const secondLease = await fixture.asOwner.mutation(
		api.automationRuns.leaseNotifications,
		{ workspaceId: fixture.workspaceId },
	);
	expect(firstLease).toEqual([
		expect.objectContaining({
			runId,
			title: "Daily review",
			body: "A scheduled result.",
			leaseToken: expect.any(String),
		}),
	]);
	expect(secondLease).toEqual([]);
	const leasedRun = await fixture.t.run(async (ctx) => await ctx.db.get(runId));
	expect(leasedRun?.notificationSentAt).toBeUndefined();
	expect(leasedRun?.notificationLeaseToken).toBe(firstLease[0]?.leaseToken);

	expect(
		await fixture.asOwner.mutation(api.automationRuns.acknowledgeNotification, {
			runId,
			leaseToken: firstLease[0]?.leaseToken ?? "missing-lease-token",
		}),
	).toBe(true);
	const acknowledgedRun = await fixture.t.run(
		async (ctx) => await ctx.db.get(runId),
	);
	expect(acknowledgedRun?.notificationSentAt).toBe(Date.now());
	expect(acknowledgedRun?.notificationLeaseToken).toBeUndefined();
	expect(
		await fixture.asOwner.query(api.automationRuns.pendingNotificationSignal, {
			workspaceId: fixture.workspaceId,
		}),
	).toBeNull();
});

test("notification leases are fenced and can be released for retry", async () => {
	const fixture = await createFixture();
	const automation = await createAutomation(fixture);
	const runId = await insertPendingScheduledResult(
		fixture,
		automation,
		"Retry this notification.",
	);
	await fixture.t.mutation(internal.automations.applyDeliveryDecision, {
		automationRunId: runId,
		meaningfulChange: true,
		stopConditionMet: false,
		summary: "Retry this notification.",
	});
	const [lease] = await fixture.asOwner.mutation(
		api.automationRuns.leaseNotifications,
		{ workspaceId: fixture.workspaceId },
	);
	if (!lease) {
		throw new Error("Expected a notification lease.");
	}

	await fixture.t.mutation(internal.automationRuns.releaseNotificationLease, {
		runId,
		leaseToken: "stale-lease-token",
	});
	expect(
		await fixture.asOwner.mutation(api.automationRuns.leaseNotifications, {
			workspaceId: fixture.workspaceId,
		}),
	).toEqual([]);

	await fixture.t.mutation(internal.automationRuns.releaseNotificationLease, {
		runId,
		leaseToken: lease.leaseToken,
	});
	expect(
		await fixture.asOwner.query(api.automationRuns.pendingNotificationSignal, {
			workspaceId: fixture.workspaceId,
		}),
	).toBe(runId);
	const [retryLease] = await fixture.asOwner.mutation(
		api.automationRuns.leaseNotifications,
		{ workspaceId: fixture.workspaceId },
	);
	expect(retryLease?.leaseToken).not.toBe(lease.leaseToken);
});

test("notification signals advance across bounded lease batches", async () => {
	const fixture = await createFixture();
	const automation = await createAutomation(fixture);
	const runIds = await fixture.t.run(async (ctx) => {
		const ids = [];
		for (let index = 0; index < 6; index += 1) {
			const now = Date.now() + index;
			ids.push(
				await ctx.db.insert("automationRuns", {
					automationId: automation.id,
					ownerTokenIdentifier: ownerIdentity.tokenIdentifier,
					workspaceId: fixture.workspaceId,
					chatId: automation.chatId,
					scheduledFor: now,
					reason: "scheduled",
					status: "completed",
					resultSummary: `Result ${index + 1}`,
					deliveryStatus: "delivered",
					isUnread: true,
					startedAt: now,
					completedAt: now,
					createdAt: now,
					updatedAt: now,
				}),
			);
		}
		return ids;
	});

	expect(
		await fixture.asOwner.query(api.automationRuns.pendingNotificationSignal, {
			workspaceId: fixture.workspaceId,
		}),
	).toBe(runIds[0]);
	expect(
		await fixture.asOwner.mutation(api.automationRuns.leaseNotifications, {
			workspaceId: fixture.workspaceId,
		}),
	).toHaveLength(5);
	expect(
		await fixture.asOwner.query(api.automationRuns.pendingNotificationSignal, {
			workspaceId: fixture.workspaceId,
		}),
	).toBe(runIds[5]);
	expect(
		await fixture.asOwner.mutation(api.automationRuns.leaseNotifications, {
			workspaceId: fixture.workspaceId,
		}),
	).toHaveLength(1);
	expect(
		await fixture.asOwner.query(api.automationRuns.pendingNotificationSignal, {
			workspaceId: fixture.workspaceId,
		}),
	).toBeNull();
});

test("run history supports pagination, read state, and archival", async () => {
	const fixture = await createFixture();
	const automation = await createAutomation(fixture);
	const runId = await insertPendingScheduledResult(
		fixture,
		automation,
		"History result.",
	);
	await fixture.t.mutation(internal.automations.applyDeliveryDecision, {
		automationRunId: runId,
		meaningfulChange: true,
		stopConditionMet: false,
		summary: "History result.",
	});

	const firstPage = await fixture.asOwner.query(api.automationRuns.list, {
		workspaceId: fixture.workspaceId,
		paginationOpts: { cursor: null, numItems: 10 },
	});
	expect(firstPage.page).toEqual([
		expect.objectContaining({ id: runId, isUnread: true }),
	]);
	await fixture.asOwner.mutation(api.automationRuns.markRead, { runId });
	const afterRead = await fixture.asOwner.query(api.automationRuns.list, {
		workspaceId: fixture.workspaceId,
		paginationOpts: { cursor: null, numItems: 10 },
	});
	expect(afterRead.page).toEqual([
		expect.objectContaining({ id: runId, isUnread: false }),
	]);
	await fixture.asOwner.mutation(api.automationRuns.archive, { runId });
	const afterArchive = await fixture.asOwner.query(api.automationRuns.list, {
		workspaceId: fixture.workspaceId,
		paginationOpts: { cursor: null, numItems: 10 },
	});
	expect(afterArchive.page).toEqual([]);
});

test("a workspace cannot exceed the active automation limit", async () => {
	const fixture = await createFixture();
	await insertActiveAutomations(fixture, 10);
	await expect(
		createAutomation(fixture, { title: "Automation 11" }),
	).rejects.toThrow("You can have up to 10 active automations");
});

test("resuming an automation cannot bypass the active limit", async () => {
	const fixture = await createFixture();
	const pausedAutomation = await createAutomation(fixture, {
		title: "Paused automation",
	});
	await fixture.asOwner.mutation(api.automations.togglePaused, {
		automationId: pausedAutomation.id,
	});
	await insertActiveAutomations(fixture, 10);

	await expect(
		fixture.asOwner.mutation(api.automations.togglePaused, {
			automationId: pausedAutomation.id,
		}),
	).rejects.toThrow("You can have up to 10 active automations");
});

test("deleting an automation stops its active assistant run", async () => {
	const fixture = await createFixture();
	const automation = await createAutomation(fixture, {
		title: "Active review",
	});
	const started = await fixture.asOwner.mutation(api.automations.runNow, {
		automationId: automation.id,
	});
	if (started.status !== "started") {
		throw new Error("Expected the automation to start.");
	}
	const running = await fixture.t.run(async (ctx) => ctx.db.get(started.runId));
	if (!running?.assistantRunId) {
		throw new Error("Expected a linked assistant run.");
	}
	const assistantRunId = running.assistantRunId;

	await fixture.asOwner.mutation(api.automations.remove, {
		automationId: automation.id,
	});

	const rows = await fixture.t.run(async (ctx) => ({
		automation: await ctx.db.get(automation.id),
		run: await ctx.db.get(started.runId),
		assistantRun: await ctx.db.get(assistantRunId),
	}));
	expect(rows.automation).toBeNull();
	expect(rows.run?.status).toBe("stopped");
	expect(rows.assistantRun?.status).toBe("stopped");
});

const startManualRun = async (fixture: Fixture) => {
	const automation = await createAutomation(fixture);
	const started = await fixture.asOwner.mutation(api.automations.runNow, {
		automationId: automation.id,
	});
	if (started.status !== "started") {
		throw new Error("Expected the automation to start.");
	}
	const run = await fixture.t.run(async (ctx) => ctx.db.get(started.runId));
	if (!run?.assistantRunId) {
		throw new Error("Expected a linked assistant run.");
	}
	return { automation, run, assistantRunId: run.assistantRunId };
};

const readRunAndDefinition = async (
	fixture: Fixture,
	run: { _id: Id<"automationRuns">; automationId: Id<"automations"> },
) =>
	await fixture.t.run(async (ctx) => ({
		run: await ctx.db.get(run._id),
		automation: await ctx.db.get(run.automationId),
	}));

test("a waiting automation run settles when its assistant run is superseded", async () => {
	const fixture = await createFixture();
	const { run, assistantRunId } = await startManualRun(fixture);

	// The workflow has already returned while the run waits on the user, so
	// only the assistant lifecycle can report the superseded ending.
	await fixture.t.run(async (ctx) => {
		await ctx.db.patch(assistantRunId, { status: "waiting_for_user" });
		const assistantRun = await ctx.db.get(assistantRunId);
		if (!assistantRun) {
			throw new Error("Expected the assistant run.");
		}
		await supersedeActiveRunForChat(ctx, assistantRun.chatId);
	});

	const settled = await readRunAndDefinition(fixture, run);
	expect(settled.run?.status).toBe("stopped");
	expect(settled.automation?.activeRunId).toBeUndefined();
	expect(settled.automation?.nextRunAt).toBeDefined();
});

test("the stale-run sweep settles a run whose assistant run disappeared", async () => {
	const fixture = await createFixture();
	const { run, assistantRunId } = await startManualRun(fixture);
	await fixture.t.run(async (ctx) => ctx.db.delete(assistantRunId));

	await fixture.t.mutation(internal.automationRuns.reconcileStaleRuns, {});
	expect((await readRunAndDefinition(fixture, run)).run?.status).toBe(
		"running",
	);

	vi.setSystemTime(Date.now() + 31 * 60 * 1000);
	await fixture.t.mutation(internal.automationRuns.reconcileStaleRuns, {});

	const settled = await readRunAndDefinition(fixture, run);
	expect(settled.run?.status).toBe("failed");
	expect(settled.run?.error).toBe("Assistant run was not found.");
	expect(settled.automation?.activeRunId).toBeUndefined();
});

test("the stale-run sweep leaves a run that waits on the user", async () => {
	const fixture = await createFixture();
	const { run, assistantRunId } = await startManualRun(fixture);
	await fixture.t.run(async (ctx) =>
		ctx.db.patch(assistantRunId, { status: "waiting_for_user" }),
	);

	vi.setSystemTime(Date.now() + 31 * 60 * 1000);
	await fixture.t.mutation(internal.automationRuns.reconcileStaleRuns, {});

	const pending = await readRunAndDefinition(fixture, run);
	expect(pending.run?.status).toBe("running");
	expect(pending.automation?.activeRunId).toBe(run._id);
});

test("automation durable fields reject oversized inputs", async () => {
	const fixture = await createFixture();
	await expect(
		createAutomation(fixture, { prompt: "x".repeat(64_001) }),
	).rejects.toThrow("up to 64,000 characters");
	await expect(
		createAutomation(fixture, { stopCondition: "x".repeat(2_001) }),
	).rejects.toThrow("up to 2,000 characters");
});

test("one-time automations complete after their scheduled assistant run", async () => {
	const fixture = await createFixture();
	const scheduledFor = Date.now() + 60_000;
	const resultText = "x".repeat(65_000);
	const automation = await fixture.asOwner.mutation(api.automations.create, {
		projectId: null,
		workspaceId: fixture.workspaceId,
		title: "One-time review",
		prompt: "Review the workspace once.",
		model: DEFAULT_CHAT_MODEL_ID,
		reasoningEffort: "medium",
		serviceTier: "auto",
		webSearchEnabled: false,
		appsEnabled: true,
		appSources: [],
		destination: "standalone",
		deliveryPolicy: "always",
		schedule: { kind: "once", at: scheduledFor, timezone: "UTC" },
		target: { kind: "workspace" },
	});

	const run = await completeScheduledAssistantRun(
		fixture,
		automation,
		resultText,
	);

	const [completedAutomation] = await fixture.asOwner.query(
		api.automations.list,
		{ workspaceId: fixture.workspaceId },
	);
	expect(completedAutomation).toMatchObject({
		id: automation.id,
		status: "completed",
		nextRunAt: null,
	});
	const stored = await fixture.t.run(async (ctx) => {
		const [storedAutomation, storedRun] = await Promise.all([
			ctx.db.get(automation.id),
			ctx.db.get(run._id),
		]);
		if (!storedAutomation || !storedRun) {
			throw new Error("Expected the completed automation run.");
		}
		return {
			observedResult: await readAutomationObservedResult(ctx, storedAutomation),
			runResult: await readAutomationRunResultText(ctx, storedRun),
		};
	});
	expect(stored.runResult).toHaveLength(64_000);
	expect(stored.observedResult).toHaveLength(64_000);
});

test("a chat can own multiple automations", async () => {
	const fixture = await createFixture();
	await fixture.asOwner.mutation(api.chats.saveMessage, {
		projectId: null,
		settings: DEFAULT_CHAT_SETTINGS,
		workspaceId: fixture.workspaceId,
		chatId: "shared-automation-chat",
		message: {
			id: "shared-user",
			role: "user",
			partsJson: JSON.stringify([{ type: "text", text: "Schedule tasks." }]),
			text: "Schedule tasks.",
			createdAt: Date.now(),
		},
	});
	const createArgs = {
		workspaceId: fixture.workspaceId,
		prompt: "Review the workspace.",
		model: DEFAULT_CHAT_MODEL_ID,
		reasoningEffort: "medium" as const,
		serviceTier: "auto" as const,
		webSearchEnabled: false,
		appsEnabled: true,
		appSources: [],
		destination: "current_chat" as const,
		deliveryPolicy: "always" as const,
		schedule,
		target: { kind: "workspace" as const },
		chatId: "shared-automation-chat",
	};
	await fixture.asOwner.mutation(api.automations.create, {
		projectId: null,
		...createArgs,
		title: "First task",
	});
	await fixture.asOwner.mutation(api.automations.create, {
		projectId: null,
		...createArgs,
		title: "Second task",
	});

	const automations = await fixture.asOwner.query(api.automations.list, {
		workspaceId: fixture.workspaceId,
	});
	expect(automations).toHaveLength(2);
	expect(automations.every((item) => item.chatId === createArgs.chatId)).toBe(
		true,
	);
});

test("standalone automation runs use definition settings in Default mode", async () => {
	const fixture = await createFixture();
	const project = await fixture.asOwner.mutation(api.projects.create, {
		workspaceId: fixture.workspaceId,
		name: "Automation project",
	});
	const automation = await fixture.asOwner.mutation(api.automations.create, {
		projectId: project._id,
		workspaceId: fixture.workspaceId,
		title: "Standalone settings",
		prompt: "Review the workspace.",
		model: GPT_6_LUNA_MODEL_ID,
		reasoningEffort: "high",
		serviceTier: "priority",
		webSearchEnabled: true,
		appsEnabled: true,
		appSources: [],
		destination: "standalone",
		deliveryPolicy: "always",
		schedule,
		target: { kind: "workspace" },
	});
	await fixture.asOwner.mutation(api.automations.runNow, {
		automationId: automation.id,
	});

	const runtime = await readAutomationRuntime(fixture, automation.id);
	const expectedSettings = {
		chatMode: CHAT_MODE.DEFAULT,
		model: GPT_6_LUNA_MODEL_ID,
		reasoningEffort: "high",
		serviceTier: "priority",
		webSearchEnabled: true,
	} satisfies ChatSettings;
	expect(runtime.chat).toMatchObject({
		...expectedSettings,
		projectId: project._id,
	});
	expect(runtime.assistantRun).toMatchObject({
		model: expectedSettings.model,
		reasoningEffort: expectedSettings.reasoningEffort,
		serviceTier: expectedSettings.serviceTier,
	});
	expect(runtime.job?.job).toMatchObject(expectedSettings);
});

test.each([
	"manual",
	"scheduled",
] as const)("%s current-chat automation runs inherit live chat settings", async (reason) => {
	const fixture = await createFixture();
	const project = await fixture.asOwner.mutation(api.projects.create, {
		workspaceId: fixture.workspaceId,
		name: `Live project ${reason}`,
	});
	const chatId = `live-settings-${reason}`;
	const liveSettings = {
		chatMode: CHAT_MODE.PLAN,
		model: GPT_6_ASTRA_MODEL_ID,
		reasoningEffort: "xhigh",
		serviceTier: "priority",
		webSearchEnabled: true,
	} satisfies ChatSettings;
	await fixture.asOwner.mutation(api.chats.saveMessage, {
		projectId: project._id,
		settings: liveSettings,
		workspaceId: fixture.workspaceId,
		chatId,
		title: "Automation chat",
		message: {
			id: "live-settings-user",
			role: "user",
			partsJson: JSON.stringify([
				{ type: "text", text: "Keep this chat configuration." },
			]),
			text: "Keep this chat configuration.",
			createdAt: Date.now(),
		},
	});
	const automation = await fixture.asOwner.mutation(api.automations.create, {
		projectId: null,
		workspaceId: fixture.workspaceId,
		title: "Different automation title",
		prompt: "Review the workspace.",
		model: GPT_6_LUNA_MODEL_ID,
		reasoningEffort: "low",
		serviceTier: "auto",
		webSearchEnabled: false,
		appsEnabled: true,
		appSources: [],
		destination: "current_chat",
		deliveryPolicy: "always",
		schedule,
		target: { kind: "workspace" },
		chatId,
	});

	if (reason === "manual") {
		await fixture.asOwner.mutation(api.automations.runNow, {
			automationId: automation.id,
		});
	} else {
		if (automation.nextRunAt === null) {
			throw new Error("Expected a scheduled automation run.");
		}
		await fixture.t.mutation(internal.automations.startScheduledRun, {
			automationId: automation.id,
			scheduledFor: automation.nextRunAt,
		});
	}

	const runtime = await readAutomationRuntime(fixture, automation.id);

	expect(runtime.chat).toMatchObject({
		title: "Automation chat",
		projectId: project._id,
		...liveSettings,
	});
	expect(runtime.assistantRun).toMatchObject({
		model: liveSettings.model,
		reasoningEffort: liveSettings.reasoningEffort,
		serviceTier: liveSettings.serviceTier,
	});
	expect(runtime.job?.job).toMatchObject(liveSettings);
	expect(runtime.job?.job.instructions).toContain("Web search is enabled.");
});

test("definition history is scoped, paginated, and retains inbox-archived runs", async () => {
	const fixture = await createFixture();
	const automation = await createAutomation(fixture);
	const other = await createAutomation(fixture, { title: "Other automation" });
	const runIds = await fixture.t.run(async (ctx) => {
		const ids: Id<"automationRuns">[] = [];
		for (let index = 0; index < 4; index++) {
			const runId = await ctx.db.insert("automationRuns", {
				automationId: automation.id,
				ownerTokenIdentifier: ownerIdentity.tokenIdentifier,
				workspaceId: fixture.workspaceId,
				chatId: automation.chatId,
				scheduledFor: Date.now() + index * 1000,
				reason: "scheduled",
				status: "completed",
				startedAt: Date.now() + index * 1000,
				completedAt: Date.now() + index * 1000,
				resultSummary: `Summary ${index}`,
				isUnread: false,
				archivedAt: index === 3 ? Date.now() : undefined,
				createdAt: Date.now(),
				updatedAt: Date.now(),
			});
			await writeAutomationRunResultText(ctx, runId, `Full result ${index}`);
			ids.push(runId);
		}
		await ctx.db.insert("automationRuns", {
			automationId: other.id,
			ownerTokenIdentifier: ownerIdentity.tokenIdentifier,
			workspaceId: fixture.workspaceId,
			chatId: other.chatId,
			scheduledFor: Date.now() + 10_000,
			reason: "manual",
			status: "failed",
			startedAt: Date.now(),
			isUnread: false,
			createdAt: Date.now(),
			updatedAt: Date.now(),
		});
		return ids;
	});
	const first = await fixture.asOwner.query(
		api.automationRuns.listForAutomation,
		{
			automationId: automation.id,
			paginationOpts: { cursor: null, numItems: 2 },
		},
	);
	expect(first.page.map((run) => run.id)).toEqual([runIds[3], runIds[2]]);
	expect(first.page[0]).not.toHaveProperty("resultText");
	expect(first.isDone).toBe(false);
	const second = await fixture.asOwner.query(
		api.automationRuns.listForAutomation,
		{
			automationId: automation.id,
			paginationOpts: { cursor: first.continueCursor, numItems: 2 },
		},
	);
	expect(second.page.map((run) => run.id)).toEqual([runIds[1], runIds[0]]);
	expect(second.isDone).toBe(true);
	const stranger = fixture.t.withIdentity({
		...ownerIdentity,
		subject: "stranger",
		tokenIdentifier: "test|stranger",
	});
	await expect(
		stranger.query(api.automationRuns.listForAutomation, {
			automationId: automation.id,
			paginationOpts: { cursor: null, numItems: 2 },
		}),
	).rejects.toThrow("Automation not found");
	expect(
		await stranger.query(api.automationRuns.getResult, { runId: runIds[3] }),
	).toBeNull();
	await expect(
		fixture.t.query(api.automationRuns.listForAutomation, {
			automationId: automation.id,
			paginationOpts: { cursor: null, numItems: 2 },
		}),
	).rejects.toThrow("You must be signed in");
});

test("standalone runs each open a new chat that can be trashed without pausing the task", async () => {
	const fixture = await createFixture();
	const automation = await createAutomation(fixture);
	const first = await completeScheduledAssistantRun(
		fixture,
		automation,
		"First result.",
	);
	await fixture.asOwner.mutation(api.automations.runNow, {
		automationId: automation.id,
	});
	const { savedAutomation, second } = await fixture.t.run(async (ctx) => {
		const savedAutomation = await ctx.db.get(automation.id);
		const second = savedAutomation?.activeRunId
			? await ctx.db.get(savedAutomation.activeRunId)
			: null;
		return { savedAutomation, second };
	});
	expect(second?.chatId).toEqual(expect.any(String));
	expect(second?.chatId).not.toBe(first.chatId);
	expect(savedAutomation?.chatId).toBe(second?.chatId);

	await fixture.asOwner.mutation(api.chats.moveToTrash, {
		workspaceId: fixture.workspaceId,
		chatId: first.chatId,
	});
	const history = await fixture.asOwner.query(
		api.automationRuns.listForAutomation,
		{
			automationId: automation.id,
			paginationOpts: { cursor: null, numItems: 10 },
		},
	);
	const titleByChat = new Map(
		history.page.map((run) => [run.chatId, run.chatTitle]),
	);
	expect(titleByChat.get(first.chatId)).toBeNull();
	expect(titleByChat.get(second?.chatId ?? "")).toEqual(expect.any(String));
	expect(
		(await fixture.t.run((ctx) => ctx.db.get(automation.id)))?.isPaused,
	).toBe(false);
});

test("a run result remains readable when its destination chat is archived or removed", async () => {
	const fixture = await createFixture();
	const automation = await createAutomation(fixture);
	const completed = await completeScheduledAssistantRun(
		fixture,
		automation,
		"The full stored result.",
	);
	const runId = completed._id;
	const result = await fixture.asOwner.query(api.automationRuns.getResult, {
		runId,
	});
	expect(result).toMatchObject({
		resultText: "The full stored result.",
		chatAvailable: true,
	});
	const getHistory = () =>
		fixture.asOwner.query(api.automationRuns.listForAutomation, {
			automationId: automation.id,
			paginationOpts: { cursor: null, numItems: 1 },
		});
	expect((await getHistory()).page[0]?.chatTitle).toEqual(expect.any(String));
	const chatId = await fixture.t.run(async (ctx) => {
		const chat = await ctx.db
			.query("chats")
			.withIndex("by_ownerTokenIdentifier_and_chatId", (q) =>
				q
					.eq("ownerTokenIdentifier", ownerIdentity.tokenIdentifier)
					.eq("chatId", completed.chatId),
			)
			.unique();
		if (!chat) throw new Error("Expected the automation chat");
		await ctx.db.patch(chat._id, { isArchived: true });
		return chat._id;
	});
	expect((await getHistory()).page[0]?.chatTitle).toBeNull();
	expect(
		await fixture.asOwner.query(api.automationRuns.getResult, { runId }),
	).toMatchObject({
		resultText: "The full stored result.",
		chatAvailable: false,
	});
	await fixture.t.run((ctx) => ctx.db.delete(chatId));
	expect(
		await fixture.asOwner.query(api.automationRuns.getResult, { runId }),
	).toMatchObject({
		resultText: "The full stored result.",
		chatAvailable: false,
	});
});
