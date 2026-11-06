import workflowTest from "@convex-dev/workflow/test";
import { CHAT_MODE } from "@workspace/ai/chat-mode";
import { DEFAULT_CHAT_SETTINGS } from "@workspace/ai/chat-settings";
import { DEFAULT_CHAT_MODEL_ID } from "@workspace/ai/models";
import { convexTest } from "convex-test";
import { expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { createQueuedRequestBodyJson } from "./assistantQueuedMessage.fixtures";
import type { AssistantQueuedMessageReplayClaimAttempt } from "./assistantQueuedMessageModel";
import {
	hydrateActiveStream,
	replaceAssistantRunStream,
	writeActiveStreamContent,
} from "./assistantRunStreamState";
import { hydrateChatMessage } from "./chatMessageContent";
import { readChatPayload } from "./chatPayloads";
import { readChatToolContent, writeChatToolContent } from "./chatToolContent";
import schema from "./schema";
import { modules } from "./test.setup";

const ownerIdentity = {
	issuer: "https://graneri.test",
	subject: "owner-subject",
	tokenIdentifier: "test|owner",
	name: "Owner",
	email: "owner@example.com",
};

const expectUnclaimedQueueRow = (
	row: Doc<"assistantQueuedMessages"> | null | undefined,
	status: "paused" | "queued",
) => {
	expect(row?.status).toBe(status);
	if (!row || row.status !== status) {
		throw new Error(`Expected ${status} queued message.`);
	}
	expect(row).not.toHaveProperty("claimedAt");
	expect(row).not.toHaveProperty("claimOrigin");
};
const requireClaimedReplay = (
	attempt: AssistantQueuedMessageReplayClaimAttempt,
) => {
	expect(attempt.status).toBe("claimed");
	if (attempt.status !== "claimed") {
		throw new Error("Expected queued replay to be claimed.");
	}
	return attempt.claimedMessage;
};

const createWorkspace = async () => {
	const t = convexTest(schema, modules);
	workflowTest.register(t);
	const asOwner = t.withIdentity(ownerIdentity);

	const workspaceId = await t.run(async (ctx) =>
		ctx.db.insert("workspaces", {
			ownerTokenIdentifier: ownerIdentity.tokenIdentifier,
			name: "Workspace",
			normalizedName: "workspace",
			createdAt: 1_000,
			updatedAt: 1_000,
		}),
	);

	return {
		asOwner,
		t,
		workspaceId,
	};
};

type WorkspaceFixture = Awaited<ReturnType<typeof createWorkspace>>;
type AsOwner = WorkspaceFixture["asOwner"];
type WorkspaceId = WorkspaceFixture["workspaceId"];

const userQuestionDecision = (
	assistantMessageId: string,
	question: string,
) => ({
	type: "user_question" as const,
	assistantMessageId,
	toolCallId: `${assistantMessageId}-question`,
	questions: [
		{
			id: "scope",
			question,
			options: [
				{ label: "Current", description: "Use the current scope." },
				{ label: "All", description: "Use every available scope." },
			],
		},
	],
});

const saveUserQuestion = async ({
	asOwner,
	assistantMessageId,
	chatId,
	question,
	workspaceId,
}: {
	asOwner: AsOwner;
	assistantMessageId: string;
	chatId: string;
	question: string;
	workspaceId: WorkspaceId;
}) =>
	await asOwner.mutation(api.chats.saveMessage, {
		projectId: null,
		settings: DEFAULT_CHAT_SETTINGS,
		workspaceId,
		chatId,
		message: {
			id: assistantMessageId,
			role: "assistant",
			partsJson: JSON.stringify([
				{
					type: "tool-request_user_input",
					toolCallId: `${assistantMessageId}-question`,
					state: "input-available",
					input: {
						questions: userQuestionDecision(assistantMessageId, question)
							.questions,
					},
				},
			]),
			text: "",
			createdAt: 2_001,
		},
	});

const reserveChatTurn = async (asOwner: AsOwner) =>
	(await asOwner.mutation(api.aiAccess.authorizeChatTurn))
		.admissionReservationId;

const createChat = async ({
	asOwner,
	chatId,
	workspaceId,
}: {
	asOwner: AsOwner;
	chatId: string;
	workspaceId: WorkspaceId;
}) => {
	await asOwner.mutation(api.chats.saveMessage, {
		projectId: null,
		settings: DEFAULT_CHAT_SETTINGS,
		workspaceId,
		chatId,
		message: {
			id: `${chatId}-user-1`,
			role: "user",
			partsJson: JSON.stringify([{ type: "text", text: "Prompt" }]),
			text: "Prompt",
			createdAt: 2_000,
		},
	});
};

const startRunWithSnapshots = async ({
	asOwner,
	chatId,
	workspaceId,
}: {
	asOwner: AsOwner;
	chatId: string;
	workspaceId: WorkspaceId;
}) => {
	const run = await asOwner.mutation(api.assistantRuns.startAssistantRun, {
		workspaceId,
		chatId,
		assistantMessageId: `${chatId}-assistant-1`,
		localCapabilitySession: null,
		model: "gpt-5",
		serviceTier: "auto",
		policy: "reject",
	});
	await asOwner.mutation(api.chats.startActiveStream, {
		workspaceId,
		chatId,
		runId: run._id,
		assistantMessageId: run.assistantMessageId,
	});
	await asOwner.mutation(api.chats.updateActiveStream, {
		workspaceId,
		chatId,
		runId: run._id,
		assistantMessageId: run.assistantMessageId,
		delta: "Partial answer",
	});
	await asOwner.mutation(api.chatToolCalls.startActiveStreamToolCall, {
		workspaceId,
		chatId,
		runId: run._id,
		assistantMessageId: run.assistantMessageId,
		toolCallId: "tool-call-1",
		toolName: "search",
	});

	return run;
};

const queuedMessageInput = (messageId: string, text: string) => ({
	messageId,
	text,
	filesJson: "[]",
	requestBodyJson: createQueuedRequestBodyJson(),
});

test.each([
	"retry",
	"delete",
])("failed runs expose a safe error until %s", async (action) => {
	const { t, asOwner, workspaceId } = await createWorkspace();
	const chatId = "chat-visible-failure";
	await createChat({ asOwner, workspaceId, chatId });
	const run = await startRunWithSnapshots({ asOwner, workspaceId, chatId });
	await asOwner.mutation(api.assistantRuns.failAssistantRun, {
		runId: run._id,
		assistantMessageId: run.assistantMessageId,
		errorText: "Private provider diagnostics",
	});
	expect(
		await asOwner.query(api.assistantRuns.getLatestRunError, {
			workspaceId,
			chatId,
		}),
	).toBe("The response failed to finish. Please try again.");
	await expect(
		t
			.withIdentity({
				...ownerIdentity,
				tokenIdentifier: "test|other",
				subject: "other",
			})
			.query(api.assistantRuns.getLatestRunError, { workspaceId, chatId }),
	).rejects.toThrow();
	if (action === "delete") {
		await asOwner.mutation(api.chatBranches.branchFromMessage, {
			workspaceId,
			chatId,
			messageId: `${chatId}-user-1`,
		});
	} else {
		await asOwner.mutation(api.assistantRuns.startAssistantRun, {
			workspaceId,
			chatId,
			assistantMessageId: "retry",
			localCapabilitySession: null,
			model: "gpt-5",
			serviceTier: "auto",
			policy: "reject",
		});
	}
	expect(
		await asOwner.query(api.assistantRuns.getLatestRunError, {
			workspaceId,
			chatId,
		}),
	).toBeNull();
});

const backgroundJob = {
	messagesJson: JSON.stringify([
		{
			id: "msg-user-background",
			role: "user",
			parts: [{ type: "text", text: "Answer in the background." }],
		},
	]),
	instructions: "Answer clearly.",
	chatMode: CHAT_MODE.DEFAULT,
	webSearchEnabled: false,
	appToolScope: "disabled" as const,
	shouldGenerateChatTitle: false,
	selectedSourceIds: [],
	defaultTimezone: "UTC",
	model: DEFAULT_CHAT_MODEL_ID,
	reasoningEffort: "medium" as const,
	serviceTier: "auto" as const,
};

const listRunEventTypes = async ({
	asOwner,
	runId,
}: {
	asOwner: AsOwner;
	runId: Id<"assistantRuns">;
}) => {
	const events = await asOwner.query(
		api.assistantRunEvents.listRunEventsAfter,
		{
			runId,
		},
	);

	return events.map((eventRecord) => eventRecord.event.type);
};

test("run start rejects an invalid local capability descriptor", async () => {
	const { asOwner, workspaceId } = await createWorkspace();
	await createChat({ asOwner, chatId: "chat-invalid-capability", workspaceId });

	await expect(
		asOwner.mutation(api.assistantRuns.startAssistantRun, {
			workspaceId,
			chatId: "chat-invalid-capability",
			assistantMessageId: "assistant-invalid-capability",
			localCapabilitySession: {
				id: "capability-1",
				label: "x".repeat(257),
			},
			model: "gpt-5",
			serviceTier: "auto",
			policy: "reject",
		}),
	).rejects.toThrow("Local capability session is invalid.");
});

test("stale assistant generations cannot finish, fail, wait, or stop a run", async () => {
	const { asOwner, t, workspaceId } = await createWorkspace();
	const chatId = "chat-stale-generation";
	await createChat({ asOwner, chatId, workspaceId });
	const run = await startRunWithSnapshots({ asOwner, chatId, workspaceId });
	const currentAssistantMessageId = `${run.assistantMessageId}-next`;
	await t.run((ctx) =>
		ctx.db.patch(run._id, { assistantMessageId: currentAssistantMessageId }),
	);

	const staleTransitionAttempts = [
		() =>
			asOwner.mutation(api.assistantRuns.finishAssistantRun, {
				runId: run._id,
				assistantMessageId: run.assistantMessageId,
			}),
		() =>
			asOwner.mutation(api.assistantRuns.failAssistantRun, {
				runId: run._id,
				assistantMessageId: run.assistantMessageId,
				errorText: "stale failure",
			}),
		() =>
			asOwner.mutation(api.assistantRuns.waitForUserDecision, {
				runId: run._id,
				assistantMessageId: run.assistantMessageId,
				pendingDecision: userQuestionDecision(
					run.assistantMessageId,
					"Stale question",
				),
			}),
		() =>
			asOwner.mutation(api.assistantRuns.requestStopAssistantRun, {
				runId: run._id,
				assistantMessageId: run.assistantMessageId,
			}),
		() =>
			asOwner.mutation(api.assistantRuns.finishStoppedAssistantRun, {
				workspaceId,
				chatId,
				runId: run._id,
				assistantMessageId: run.assistantMessageId,
			}),
	];
	for (const attemptTransition of staleTransitionAttempts) {
		await expect(attemptTransition()).rejects.toThrow(
			"Assistant run generation is no longer active.",
		);
	}

	const persistedRun = await t.run((ctx) => ctx.db.get(run._id));
	expect(persistedRun).toMatchObject({
		status: "running",
		assistantMessageId: currentAssistantMessageId,
	});
});

test("run plans project active progress and persist as durable events", async () => {
	const { asOwner, t, workspaceId } = await createWorkspace();
	const chatId = "chat-run-plan";
	await createChat({ asOwner, chatId, workspaceId });
	const run = await startRunWithSnapshots({ asOwner, chatId, workspaceId });
	const submittedPlan = [
		{ step: "  Inspect current behavior  ", status: "completed" as const },
		{ step: "Implement the projection", status: "in_progress" as const },
		{ step: "Verify the result", status: "pending" as const },
	];
	const canonicalPlan = [
		{ step: "Inspect current behavior", status: "completed" as const },
		{ step: "Implement the projection", status: "in_progress" as const },
		{ step: "Verify the result", status: "pending" as const },
	];

	await asOwner.mutation(api.assistantRunActivity.publishPlan, {
		runId: run._id,
		plan: submittedPlan,
	});

	await expect(
		asOwner.query(api.assistantRunActivity.getActivePlan, {
			runId: run._id,
		}),
	).resolves.toEqual(canonicalPlan);
	const planEvent = (
		await asOwner.query(api.assistantRunEvents.listRunEventsAfter, {
			runId: run._id,
		})
	).find(({ event }) => event.type === "plan.updated");
	expect(planEvent?.event).toEqual({
		type: "plan.updated",
		plan: canonicalPlan,
	});

	await asOwner.mutation(api.assistantRuns.finishAssistantRun, {
		runId: run._id,
		assistantMessageId: run.assistantMessageId,
	});
	await expect(
		asOwner.query(api.assistantRunActivity.getActivePlan, {
			runId: run._id,
		}),
	).resolves.toBeNull();
	const storedActivity = await t.run(async (ctx) =>
		ctx.db
			.query("assistantRunActivities")
			.withIndex("by_runId", (q) => q.eq("runId", run._id))
			.unique(),
	);
	expect(storedActivity).toBeNull();
	expect(await listRunEventTypes({ asOwner, runId: run._id })).toContain(
		"plan.updated",
	);
});

test("run plans reject ambiguous progress ordering", async () => {
	const { asOwner, workspaceId } = await createWorkspace();
	const chatId = "chat-invalid-run-plan";
	await createChat({ asOwner, chatId, workspaceId });
	const run = await startRunWithSnapshots({ asOwner, chatId, workspaceId });

	await expect(
		asOwner.mutation(api.assistantRunActivity.publishPlan, {
			runId: run._id,
			plan: [
				{ step: "Pending first", status: "pending" },
				{ step: "Active second", status: "in_progress" },
			],
		}),
	).rejects.toThrow("ordered as completed, active, then pending");
});

test("a superseded run cannot publish activity into its replacement", async () => {
	const { asOwner, workspaceId } = await createWorkspace();
	const chatId = "chat-stale-run-plan";
	await createChat({ asOwner, chatId, workspaceId });
	const staleRun = await startRunWithSnapshots({
		asOwner,
		chatId,
		workspaceId,
	});
	const replacementRun = await asOwner.mutation(
		api.assistantRuns.startAssistantRun,
		{
			workspaceId,
			chatId,
			assistantMessageId: "replacement-assistant-message",
			localCapabilitySession: null,
			model: "gpt-5",
			serviceTier: "auto",
			policy: "supersede",
		},
	);

	await expect(
		asOwner.mutation(api.assistantRunActivity.publishPlan, {
			runId: staleRun._id,
			plan: [
				{ step: "Stale work", status: "in_progress" },
				{ step: "Wrong destination", status: "pending" },
			],
		}),
	).rejects.toThrow("only be updated while the run is active");
	await expect(
		asOwner.query(api.assistantRunActivity.getActivePlan, {
			runId: replacementRun._id,
		}),
	).resolves.toBeNull();
});

test("completed assistant response stays unread until the chat is opened", async () => {
	const { asOwner, workspaceId } = await createWorkspace();
	const chatId = "chat-unread-completion";
	await createChat({ asOwner, chatId, workspaceId });
	const run = await startRunWithSnapshots({
		asOwner,
		chatId,
		workspaceId,
	});

	const finishedRun = await asOwner.mutation(
		api.assistantRuns.finishAssistantRun,
		{ runId: run._id, assistantMessageId: run.assistantMessageId },
	);
	const unreadChat = (
		await asOwner.query(api.chats.list, { workspaceId })
	).find((chat) => chat.chatId === chatId);

	expect(unreadChat?.unreadAssistantCompletedAt).toBe(finishedRun.finishedAt);

	await asOwner.mutation(api.chats.markAssistantCompletionRead, {
		workspaceId,
		chatId,
	});
	const readChat = (await asOwner.query(api.chats.list, { workspaceId })).find(
		(chat) => chat.chatId === chatId,
	);

	expect(readChat?.unreadAssistantCompletedAt).toBeUndefined();
});

test("background start atomically creates a Convex-owned run and finalizes its rich snapshot", async () => {
	vi.useFakeTimers();
	const { asOwner, t, workspaceId } = await createWorkspace();
	const chatId = "chat-background-complete";
	await createChat({ asOwner, chatId, workspaceId });
	const admissionReservationId = await reserveChatTurn(asOwner);

	const run = await asOwner.mutation(api.assistantRunBackground.start, {
		workspaceId,
		chatId,
		assistantMessageId: "msg-assistant-background",
		admissionReservationId,
		policy: "reject",
		job: backgroundJob,
	});
	const initialState = await t.run(async (ctx) => ({
		storedRun: await ctx.db.get(run._id),
		stream: await ctx.db
			.query("chatActiveStreams")
			.withIndex("by_runId", (q) => q.eq("runId", run._id))
			.unique(),
	}));

	expect(initialState.storedRun).toMatchObject({
		producer: "convex",
		status: "running",
		assistantMessageId: "msg-assistant-background",
	});
	expect(
		await t.run(async (ctx) =>
			initialState.stream
				? hydrateActiveStream(ctx, initialState.stream)
				: null,
		),
	).toMatchObject({
		text: "",
		partsJson: "[]",
	});

	const pendingPartsJson = JSON.stringify([
		{ type: "reasoning", text: "Considered the request." },
		{
			type: "tool-search_notes",
			toolCallId: "tool-call-background",
			state: "input-available",
			input: { query: "answer" },
		},
	]);
	expect(
		await t.mutation(internal.assistantRunBackgroundState.persistSnapshot, {
			runId: run._id,
			assistantMessageId: run.assistantMessageId,
			update: {
				type: "replace",
				text: "",
				partsJson: pendingPartsJson,
			},
		}),
	).toBe(true);
	const pendingToolCall = await t.run(async (ctx) =>
		ctx.db
			.query("chatToolCalls")
			.withIndex("by_runId", (q) => q.eq("runId", run._id))
			.unique(),
	);
	expect(pendingToolCall?.status).toBe("pending");
	if (!pendingToolCall) throw new Error("Expected pending tool call.");
	expect(
		await t.run((ctx) => readChatToolContent(ctx, pendingToolCall.contentId)),
	).toEqual({ inputJson: JSON.stringify({ query: "answer" }) });

	const partsJson = JSON.stringify([
		{ type: "reasoning", text: "Considered the request." },
		{
			type: "tool-search_notes",
			toolCallId: "tool-call-background",
			state: "output-available",
			input: { query: "answer" },
			output: { matches: 1 },
		},
		{ type: "text", text: "Background answer." },
	]);
	// A flush that only extends the last text part sends just the suffix.
	const parts: unknown[] = JSON.parse(partsJson);
	expect(
		await t.mutation(internal.assistantRunBackgroundState.persistSnapshot, {
			runId: run._id,
			assistantMessageId: run.assistantMessageId,
			update: {
				type: "replace",
				text: "Background",
				partsJson: JSON.stringify([
					...parts.slice(0, 2),
					{ type: "text", text: "Background" },
				]),
			},
		}),
	).toBe(true);
	expect(
		await t.mutation(internal.assistantRunBackgroundState.persistSnapshot, {
			runId: run._id,
			assistantMessageId: run.assistantMessageId,
			update: {
				type: "append",
				delta: " answer.",
				partsTextAppend: { index: 2, delta: " answer." },
			},
		}),
	).toBe(true);
	expect(
		await t.run(async (ctx) => {
			const stream = await ctx.db
				.query("chatActiveStreams")
				.withIndex("by_runId", (q) => q.eq("runId", run._id))
				.unique();
			return stream ? await hydrateActiveStream(ctx, stream) : null;
		}),
	).toMatchObject({ text: "Background answer.", partsJson });
	expect(
		await t.mutation(internal.assistantRunBackgroundState.checkpointStep, {
			runId: run._id,
			assistantMessageId: run.assistantMessageId,
			stepIndex: 0,
			text: "Background answer.",
			partsJson,
			outcome: "completed",
			usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 },
		}),
	).toBe(true);
	expect(
		await t.mutation(internal.assistantRunBackgroundState.applyStepOutcome, {
			runId: run._id,
			assistantMessageId: run.assistantMessageId,
			stepIndex: 0,
		}),
	).toBe("completed");
	expect(
		await t.mutation(internal.chats.updateTitleForCompletedRun, {
			runId: run._id,
			title: "Background answer title",
		}),
	).toBe(true);
	expect(
		await asOwner.query(api.chats.getSession, { workspaceId, chatId }),
	).toMatchObject({ title: "Background answer title" });
	await asOwner.mutation(api.chats.updateTitle, {
		workspaceId,
		chatId,
		title: "User-selected title",
	});
	expect(
		await t.mutation(internal.chats.updateTitleForCompletedRun, {
			runId: run._id,
			title: "Late generated title",
		}),
	).toBe(false);
	expect(
		await asOwner.query(api.chats.getSession, { workspaceId, chatId }),
	).toMatchObject({ title: "User-selected title" });

	const finalState = await t.run(async (ctx) => ({
		storedRun: await ctx.db.get(run._id),
		messages: await ctx.db.query("chatMessages").collect(),
		streams: await ctx.db.query("chatActiveStreams").collect(),
		toolCalls: await ctx.db.query("chatToolCalls").collect(),
		jobs: await ctx.db.query("assistantRunJobs").collect(),
		events: await ctx.db
			.query("assistantRunEvents")
			.withIndex("by_runId_and_eventIndex", (q) => q.eq("runId", run._id))
			.collect(),
	}));
	expect(finalState.storedRun).toMatchObject({ status: "completed" });
	expect(
		await t.run((ctx) =>
			Promise.all(
				finalState.messages.map((message) => hydrateChatMessage(ctx, message)),
			),
		),
	).toContainEqual(
		expect.objectContaining({
			messageId: "msg-assistant-background",
			text: "Background answer.",
			partsJson,
		}),
	);
	expect(finalState.streams).toHaveLength(0);
	expect(finalState.toolCalls).toHaveLength(0);
	expect(finalState.jobs).toHaveLength(0);
	const finalEventTypes = finalState.events.map((event) => event.event.type);
	expect(
		finalEventTypes.filter((type) => type === "tool.started"),
	).toHaveLength(1);
	expect(
		finalEventTypes.filter((type) => type === "tool.completed"),
	).toHaveLength(1);
	await expect(
		asOwner.mutation(api.assistantRunBackground.start, {
			workspaceId,
			chatId,
			assistantMessageId: "msg-assistant-reused-admission",
			admissionReservationId,
			policy: "reject",
			job: backgroundJob,
		}),
	).rejects.toThrow("Assistant generation admission reservation is invalid.");
	vi.useRealTimers();
});

test("background approval waits durably and failure cleans its runtime snapshot", async () => {
	vi.useFakeTimers();
	const { asOwner, t, workspaceId } = await createWorkspace();
	const chatId = "chat-background-approval";
	await createChat({ asOwner, chatId, workspaceId });
	const run = await asOwner.mutation(api.assistantRunBackground.start, {
		workspaceId,
		chatId,
		assistantMessageId: "msg-assistant-approval",
		admissionReservationId: await reserveChatTurn(asOwner),
		policy: "reject",
		job: backgroundJob,
	});
	const approvalRequest = {
		type: "tool-delete_automation",
		toolCallId: "tool-call-1",
		input: { automationId: "automation-1" },
		callProviderMetadata: {
			openai: { itemId: "fc_approval_generation", namespace: "tools" },
		},
		approval: { id: "approval-1" },
		state: "approval-requested",
	};
	await t.mutation(internal.assistantRunBackgroundState.persistSnapshot, {
		runId: run._id,
		assistantMessageId: run.assistantMessageId,
		update: {
			type: "replace",
			text: "",
			partsJson: JSON.stringify([approvalRequest]),
		},
	});

	expect(
		await t.mutation(internal.assistantRunBackgroundState.checkpointStep, {
			runId: run._id,
			assistantMessageId: run.assistantMessageId,
			stepIndex: 0,
			text: "",
			partsJson: JSON.stringify([approvalRequest]),
			outcome: "waiting_for_user",
			usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 },
			pendingDecision: {
				type: "tool_approval",
				approvalId: "approval-1",
				assistantMessageId: run.assistantMessageId,
				toolCallId: "tool-call-1",
				toolName: "delete_automation",
				consequence:
					"This action can change data or perform an external action.",
			},
		}),
	).toBe(true);
	expect(
		await t.mutation(internal.assistantRunBackgroundState.applyStepOutcome, {
			runId: run._id,
			assistantMessageId: run.assistantMessageId,
			stepIndex: 0,
		}),
	).toBe("waiting_for_user");
	const waitingState = await t.run(async (ctx) => ({
		run: await ctx.db.get(run._id),
		streamCount: (await ctx.db.query("chatActiveStreams").collect()).length,
		jobCount: (await ctx.db.query("assistantRunJobs").collect()).length,
		messages: await ctx.db.query("chatMessages").collect(),
	}));
	expect(waitingState.run).toMatchObject({
		status: "waiting_for_user",
		phase: "tool_approval",
	});
	expect(waitingState.streamCount).toBe(1);
	expect(waitingState.jobCount).toBe(1);
	expect(waitingState.messages).toContainEqual(
		expect.objectContaining({ messageId: run.assistantMessageId }),
	);
	await t.mutation(internal.assistantRunBackgroundState.fail, {
		runId: run._id,
		errorText: "Stale action failure.",
	});
	expect(await t.run(async (ctx) => (await ctx.db.get(run._id))?.status)).toBe(
		"waiting_for_user",
	);

	await asOwner.mutation(api.toolApprovals.acceptResponse, {
		workspaceId,
		chatId,
		runId: run._id,
		admissionReservationId: await reserveChatTurn(asOwner),
		nextAssistantMessageId: "msg-assistant-after-approval",
		message: {
			id: run.assistantMessageId,
			role: "assistant",
			partsJson: JSON.stringify([
				{
					...approvalRequest,
					approval: { id: "approval-1", approved: true },
					state: "approval-responded",
				},
			]),
			text: "",
			createdAt: Date.now(),
		},
	});
	const resumedState = await t.run(async (ctx) => ({
		run: await ctx.db.get(run._id),
		stream: await ctx.db
			.query("chatActiveStreams")
			.withIndex("by_runId", (q) => q.eq("runId", run._id))
			.unique(),
		jobCount: (await ctx.db.query("assistantRunJobs").collect()).length,
		job: await ctx.db
			.query("assistantRunJobs")
			.withIndex("by_runId", (q) => q.eq("runId", run._id))
			.unique(),
	}));
	expect(resumedState.run).toMatchObject({
		status: "running",
		assistantMessageId: "msg-assistant-after-approval",
	});
	expect(
		await t.run(async (ctx) =>
			resumedState.stream
				? hydrateActiveStream(ctx, resumedState.stream)
				: null,
		),
	).toMatchObject({
		assistantMessageId: "msg-assistant-after-approval",
		partsJson: "[]",
	});
	expect(resumedState.jobCount).toBe(1);
	const resumedMessages = JSON.parse(
		await t.run(async (ctx) =>
			resumedState.job
				? await readChatPayload(ctx, resumedState.job.messages)
				: "[]",
		),
	) as Array<{
		id: string;
		parts: Array<{
			state?: string;
			callProviderMetadata?: {
				openai?: { itemId?: string; namespace?: string };
			};
		}>;
	}>;
	expect(resumedMessages.at(-1)).toMatchObject({
		id: run.assistantMessageId,
		parts: [
			expect.objectContaining({
				state: "approval-responded",
				callProviderMetadata: { openai: { namespace: "tools" } },
			}),
		],
	});
	expect(
		resumedMessages.at(-1)?.parts[0]?.callProviderMetadata?.openai?.itemId,
	).toBeUndefined();
	await t.mutation(internal.assistantRunBackgroundState.fail, {
		runId: run._id,
		errorText: "Approval continuation failed.",
	});
	const failedState = await t.run(async (ctx) => ({
		run: await ctx.db.get(run._id),
		streamCount: (await ctx.db.query("chatActiveStreams").collect()).length,
		jobCount: (await ctx.db.query("assistantRunJobs").collect()).length,
	}));
	expect(failedState.run).toMatchObject({
		status: "failed",
		errorText: "Approval continuation failed.",
	});
	expect(failedState.streamCount).toBe(0);
	expect(failedState.jobCount).toBe(0);
	vi.useRealTimers();
});

test("accepted steering waits for a pending decision and continues exactly once after resolution", async () => {
	vi.useFakeTimers();
	const { asOwner, t, workspaceId } = await createWorkspace();
	const chatId = "chat-background-approval-with-steer";
	await createChat({ asOwner, chatId, workspaceId });
	const run = await asOwner.mutation(api.assistantRunBackground.start, {
		workspaceId,
		chatId,
		assistantMessageId: "msg-assistant-approval-with-steer",
		admissionReservationId: await reserveChatTurn(asOwner),
		policy: "reject",
		job: backgroundJob,
	});
	const approvalRequest = {
		type: "tool-delete_automation",
		toolCallId: "tool-call-with-steer",
		input: { automationId: "automation-1" },
		approval: { id: "approval-with-steer" },
		state: "approval-requested",
	};
	await t.mutation(internal.assistantRunBackgroundState.persistSnapshot, {
		runId: run._id,
		assistantMessageId: run.assistantMessageId,
		update: {
			type: "replace",
			text: "",
			partsJson: JSON.stringify([approvalRequest]),
		},
	});
	await t.mutation(internal.assistantRunBackgroundState.checkpointStep, {
		runId: run._id,
		assistantMessageId: run.assistantMessageId,
		stepIndex: 0,
		text: "",
		partsJson: JSON.stringify([approvalRequest]),
		outcome: "waiting_for_user",
		usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 },
		pendingDecision: {
			type: "tool_approval",
			approvalId: "approval-with-steer",
			assistantMessageId: run.assistantMessageId,
			toolCallId: "tool-call-with-steer",
			toolName: "delete_automation",
			consequence: "This action can change data or perform an external action.",
		},
	});
	const queuedMessage = await asOwner.mutation(
		api.assistantQueuedMessages.enqueueForActiveRun,
		{
			workspaceId,
			chatId,
			runId: run._id,
			message: queuedMessageInput(
				"msg-user-steer-after-approval",
				"Apply this after I approve.",
			),
		},
	);
	const claimedMessage = await asOwner.mutation(
		api.assistantQueuedMessages.claimForSteer,
		{ runId: run._id, queuedMessageId: queuedMessage._id },
	);
	await asOwner.mutation(
		api.assistantQueuedMessageAcceptances.acceptSteeredUserMessage,
		{
			projectId: null,
			settings: DEFAULT_CHAT_SETTINGS,
			workspaceId,
			chatId,
			runId: run._id,
			assistantMessageId: run.assistantMessageId,
			admissionReservationId: await reserveChatTurn(asOwner),
			queuedMessageId: claimedMessage._id,
			claimVersion: claimedMessage.claimVersion,
			message: {
				id: claimedMessage.messageId,
				role: "user",
				partsJson: JSON.stringify([
					{ type: "text", text: claimedMessage.text },
				]),
				text: claimedMessage.text,
				createdAt: 3_000,
			},
		},
	);

	expect(
		await t.mutation(internal.assistantRunBackgroundState.applyStepOutcome, {
			runId: run._id,
			assistantMessageId: run.assistantMessageId,
			stepIndex: 0,
		}),
	).toBe("waiting_for_user");
	const waitingState = await t.run(async (ctx) => ({
		run: await ctx.db.get(run._id),
		pendingSteerInputs: await ctx.db
			.query("assistantRunSteerInputs")
			.withIndex("by_runId_and_assistantMessageId_and_createdAt", (q) =>
				q.eq("runId", run._id).eq("assistantMessageId", run.assistantMessageId),
			)
			.collect(),
	}));
	expect(waitingState.run).toMatchObject({
		status: "waiting_for_user",
		pendingDecision: expect.objectContaining({
			approvalId: "approval-with-steer",
		}),
	});
	expect(waitingState.pendingSteerInputs).toHaveLength(1);

	await asOwner.mutation(api.toolApprovals.acceptResponse, {
		workspaceId,
		chatId,
		runId: run._id,
		admissionReservationId: await reserveChatTurn(asOwner),
		nextAssistantMessageId: "msg-assistant-after-approval-with-steer",
		message: {
			id: run.assistantMessageId,
			role: "assistant",
			partsJson: JSON.stringify([
				{
					...approvalRequest,
					approval: { id: "approval-with-steer", approved: true },
					state: "approval-responded",
				},
			]),
			text: "",
			createdAt: Date.now(),
		},
	});
	const resumedState = await t.run(async (ctx) => ({
		run: await ctx.db.get(run._id),
		job: await ctx.db
			.query("assistantRunJobs")
			.withIndex("by_runId", (q) => q.eq("runId", run._id))
			.unique(),
		pendingSteerInputs: await ctx.db
			.query("assistantRunSteerInputs")
			.withIndex("by_runId_and_assistantMessageId_and_createdAt", (q) =>
				q.eq("runId", run._id),
			)
			.collect(),
	}));
	expect(resumedState.run).toMatchObject({
		status: "running",
		assistantMessageId: "msg-assistant-after-approval-with-steer",
	});
	expect(resumedState.run?.pendingDecision).toBeUndefined();
	expect(resumedState.pendingSteerInputs).toHaveLength(0);
	const resumedMessages = JSON.parse(
		await t.run(async (ctx) =>
			resumedState.job
				? await readChatPayload(ctx, resumedState.job.messages)
				: "[]",
		),
	) as Array<{ id: string }>;
	expect(resumedMessages.slice(-2).map((message) => message.id)).toEqual([
		run.assistantMessageId,
		"msg-user-steer-after-approval",
	]);
	expect(
		resumedMessages.filter(
			(message) => message.id === "msg-user-steer-after-approval",
		),
	).toHaveLength(1);
	vi.useRealTimers();
});

test("background steering completes the current generation and continues the same run", async () => {
	vi.useFakeTimers();
	const { asOwner, t, workspaceId } = await createWorkspace();
	const chatId = "chat-background-steer";
	await createChat({ asOwner, chatId, workspaceId });
	const run = await asOwner.mutation(api.assistantRunBackground.start, {
		workspaceId,
		chatId,
		assistantMessageId: "msg-assistant-before-steer",
		admissionReservationId: await reserveChatTurn(asOwner),
		policy: "reject",
		job: backgroundJob,
	});
	const currentGenerationPartsJson = JSON.stringify([
		{
			type: "reasoning",
			text: "Inspected the current state.",
			state: "done",
			providerMetadata: {
				openai: {
					itemId: "rs_current_generation",
					reasoningEncryptedContent: "encrypted-current-reasoning",
				},
			},
		},
		{ type: "text", text: "Partial answer" },
	]);
	await t.mutation(internal.assistantRunBackgroundState.persistSnapshot, {
		runId: run._id,
		assistantMessageId: run.assistantMessageId,
		update: {
			type: "replace",
			text: "Partial answer",
			partsJson: currentGenerationPartsJson,
		},
	});
	expect(
		await t.mutation(internal.assistantRunBackgroundState.checkpointStep, {
			runId: run._id,
			assistantMessageId: run.assistantMessageId,
			stepIndex: 0,
			text: "Partial answer",
			partsJson: currentGenerationPartsJson,
			outcome: "continue",
			usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 },
		}),
	).toBe(true);
	const sameGenerationJobMessages = await t.run(async (ctx) => {
		const job = await ctx.db
			.query("assistantRunJobs")
			.withIndex("by_runId", (q) => q.eq("runId", run._id))
			.unique();
		return JSON.parse(
			job ? await readChatPayload(ctx, job.messages) : "[]",
		) as Array<{
			id: string;
			parts: Array<{
				providerMetadata?: { openai?: { itemId?: string } };
			}>;
		}>;
	});
	expect(
		sameGenerationJobMessages.find(
			(message) => message.id === run.assistantMessageId,
		)?.parts[0]?.providerMetadata?.openai?.itemId,
	).toBe("rs_current_generation");
	const remainingQueuedMessage = await asOwner.mutation(
		api.assistantQueuedMessages.enqueueForActiveRun,
		{
			workspaceId,
			chatId,
			runId: run._id,
			message: queuedMessageInput(
				"msg-user-later",
				"Keep this queued for later.",
			),
		},
	);
	const queuedMessage = await asOwner.mutation(
		api.assistantQueuedMessages.enqueueForActiveRun,
		{
			workspaceId,
			chatId,
			runId: run._id,
			message: queuedMessageInput(
				"msg-user-steer",
				"Focus on the reliability risks.",
			),
		},
	);
	const claimedMessage = await asOwner.mutation(
		api.assistantQueuedMessages.claimForSteer,
		{ runId: run._id, queuedMessageId: queuedMessage._id },
	);
	const acceptArgs = {
		projectId: null,
		settings: DEFAULT_CHAT_SETTINGS,
		workspaceId,
		chatId,
		runId: run._id,
		assistantMessageId: run.assistantMessageId,
		admissionReservationId: await reserveChatTurn(asOwner),
		queuedMessageId: claimedMessage._id,
		claimVersion: claimedMessage.claimVersion,
		message: {
			id: claimedMessage.messageId,
			role: "user" as const,
			partsJson: JSON.stringify([{ type: "text", text: claimedMessage.text }]),
			text: claimedMessage.text,
			createdAt: 3_000,
		},
	};
	await asOwner.mutation(
		api.assistantQueuedMessageAcceptances.acceptSteeredUserMessage,
		acceptArgs,
	);
	const acceptedState = await t.run(async (ctx) => ({
		run: await ctx.db.get(run._id),
		pendingSteerInputs: await ctx.db
			.query("assistantRunSteerInputs")
			.withIndex("by_runId_and_assistantMessageId_and_createdAt", (q) =>
				q.eq("runId", run._id).eq("assistantMessageId", run.assistantMessageId),
			)
			.collect(),
	}));
	expect(acceptedState.run?.assistantMessageId).toBe(run.assistantMessageId);
	expect(acceptedState.pendingSteerInputs).toHaveLength(1);
	expect(await t.run((ctx) => ctx.db.get(queuedMessage._id))).toBeNull();

	expect(
		await t.mutation(internal.assistantRunBackgroundState.applyStepOutcome, {
			runId: run._id,
			assistantMessageId: run.assistantMessageId,
			stepIndex: 0,
		}),
	).toBe("completed");

	const state = await t.run(async (ctx) => ({
		run: await ctx.db.get(run._id),
		stream: await ctx.db
			.query("chatActiveStreams")
			.withIndex("by_runId", (q) => q.eq("runId", run._id))
			.unique(),
		messages: await ctx.db.query("chatMessages").collect(),
		job: await ctx.db
			.query("assistantRunJobs")
			.withIndex("by_runId", (q) => q.eq("runId", run._id))
			.unique(),
	}));
	expect(state.run).toMatchObject({
		status: "running",
	});
	expect(state.run?.assistantMessageId).not.toBe(run.assistantMessageId);
	expect(
		await t.run(async (ctx) =>
			state.stream ? hydrateActiveStream(ctx, state.stream) : null,
		),
	).toMatchObject({
		assistantMessageId: state.run?.assistantMessageId,
		partsJson: "[]",
	});
	expect(state.messages).toEqual(
		expect.arrayContaining([
			expect.objectContaining({
				messageId: "msg-assistant-before-steer",
			}),
			expect.objectContaining({ messageId: "msg-user-steer" }),
		]),
	);
	const jobMessages = JSON.parse(
		await t.run(async (ctx) =>
			state.job ? await readChatPayload(ctx, state.job.messages) : "[]",
		),
	) as Array<{
		id: string;
		parts: Array<{
			providerMetadata?: {
				openai?: {
					itemId?: string;
					reasoningEncryptedContent?: string;
				};
			};
		}>;
	}>;
	expect(jobMessages.slice(-2)).toMatchObject([
		{ id: "msg-assistant-before-steer" },
		{ id: "msg-user-steer" },
	]);
	const continuedJobMessage = jobMessages.find(
		(message) => message.id === "msg-assistant-before-steer",
	);
	expect(continuedJobMessage?.parts[0]?.providerMetadata?.openai).toEqual({
		itemId: "rs_current_generation",
		reasoningEncryptedContent: "encrypted-current-reasoning",
	});
	expect(
		await t.mutation(internal.assistantRunBackgroundState.persistSnapshot, {
			runId: run._id,
			assistantMessageId: "msg-assistant-before-steer",
			update: {
				type: "replace",
				text: "Stale answer",
				partsJson: JSON.stringify([{ type: "text", text: "Stale answer" }]),
			},
		}),
	).toBe(false);
	await t.mutation(internal.assistantRunBackgroundState.fail, {
		runId: run._id,
		assistantMessageId: "msg-assistant-before-steer",
		errorText: "Stale generation failure.",
	});
	expect(await t.run(async (ctx) => (await ctx.db.get(run._id))?.status)).toBe(
		"running",
	);
	await t.mutation(internal.assistantRunBackgroundState.fail, {
		runId: run._id,
		assistantMessageId: state.run?.assistantMessageId,
		errorText: "Steering continuation failed.",
	});
	expect(await t.run((ctx) => ctx.db.get(queuedMessage._id))).toBeNull();
	expect(
		await t.run((ctx) => ctx.db.get(remainingQueuedMessage._id)),
	).toMatchObject({ status: "paused" });
	vi.useRealTimers();
});

test("accepted steering stays consumed when continuation setup fails", async () => {
	const { asOwner, t, workspaceId } = await createWorkspace();
	const chatId = "chat-background-steer-setup-failure";
	await createChat({ asOwner, chatId, workspaceId });
	const run = await asOwner.mutation(api.assistantRunBackground.start, {
		workspaceId,
		chatId,
		assistantMessageId: "msg-assistant-before-failed-continuation",
		admissionReservationId: await reserveChatTurn(asOwner),
		policy: "reject",
		job: backgroundJob,
	});
	await t.mutation(internal.assistantRunBackgroundState.checkpointStep, {
		runId: run._id,
		assistantMessageId: run.assistantMessageId,
		stepIndex: 0,
		text: "Completed boundary",
		partsJson: JSON.stringify([{ type: "text", text: "Completed boundary" }]),
		outcome: "continue",
		usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 },
	});
	const queuedMessage = await asOwner.mutation(
		api.assistantQueuedMessages.enqueueForActiveRun,
		{
			workspaceId,
			chatId,
			runId: run._id,
			message: queuedMessageInput(
				"msg-user-accepted-before-setup-failure",
				"Continue with this accepted direction.",
			),
		},
	);
	const claimedMessage = await asOwner.mutation(
		api.assistantQueuedMessages.claimForSteer,
		{ runId: run._id, queuedMessageId: queuedMessage._id },
	);
	await asOwner.mutation(
		api.assistantQueuedMessageAcceptances.acceptSteeredUserMessage,
		{
			projectId: null,
			settings: DEFAULT_CHAT_SETTINGS,
			workspaceId,
			chatId,
			runId: run._id,
			assistantMessageId: run.assistantMessageId,
			admissionReservationId: await reserveChatTurn(asOwner),
			queuedMessageId: claimedMessage._id,
			claimVersion: claimedMessage.claimVersion,
			message: {
				id: claimedMessage.messageId,
				role: "user",
				partsJson: JSON.stringify([
					{ type: "text", text: claimedMessage.text },
				]),
				text: claimedMessage.text,
				createdAt: 3_000,
			},
		},
	);
	await t.run(async (ctx) => {
		const stream = await ctx.db
			.query("chatActiveStreams")
			.withIndex("by_runId", (q) => q.eq("runId", run._id))
			.unique();
		if (!stream) {
			throw new Error("Expected active stream.");
		}
		await ctx.db.patch(stream._id, {
			assistantMessageId: "corrupt-continuation-generation",
		});
	});

	await expect(
		t.mutation(internal.assistantRunBackgroundState.applyStepOutcome, {
			runId: run._id,
			assistantMessageId: run.assistantMessageId,
			stepIndex: 0,
		}),
	).rejects.toThrow("Steered assistant run state could not be continued.");
	const state = await t.run(async (ctx) => ({
		acceptedRow: await ctx.db.get(queuedMessage._id),
		pendingInputs: await ctx.db
			.query("assistantRunSteerInputs")
			.withIndex("by_runId_and_assistantMessageId_and_createdAt", (q) =>
				q.eq("runId", run._id).eq("assistantMessageId", run.assistantMessageId),
			)
			.collect(),
		run: await ctx.db.get(run._id),
	}));
	expect(state.acceptedRow).toBeNull();
	expect(state.pendingInputs).toHaveLength(1);
	expect(state.run).toMatchObject({
		assistantMessageId: run.assistantMessageId,
		status: "running",
	});
});

test("background start rejects unsupported models before scheduling work", async () => {
	const { asOwner, workspaceId } = await createWorkspace();
	const chatId = "chat-background-invalid-model";
	await createChat({ asOwner, chatId, workspaceId });

	await expect(
		asOwner.mutation(api.assistantRunBackground.start, {
			workspaceId,
			chatId,
			assistantMessageId: "msg-assistant-invalid-model",
			admissionReservationId: await reserveChatTurn(asOwner),
			policy: "reject",
			job: { ...backgroundJob, model: "gpt-unbounded" },
		}),
	).rejects.toThrow("Assistant run model is not supported.");
});

test("queued replay projects prior provider items onto its new generation", async () => {
	vi.useFakeTimers();
	const { asOwner, t, workspaceId } = await createWorkspace();
	const chatId = "chat-background-replay-context";
	await createChat({ asOwner, chatId, workspaceId });
	const firstRun = await startRunWithSnapshots({
		asOwner,
		chatId,
		workspaceId,
	});
	const queuedMessage = await asOwner.mutation(
		api.assistantQueuedMessages.enqueueForActiveRun,
		{
			workspaceId,
			chatId,
			runId: firstRun._id,
			message: queuedMessageInput("queued-replay", "Continue safely"),
		},
	);
	await asOwner.mutation(api.assistantRuns.finishAssistantRun, {
		runId: firstRun._id,
		assistantMessageId: firstRun.assistantMessageId,
	});
	const claimedMessage = requireClaimedReplay(
		await asOwner.mutation(api.assistantQueuedMessages.claimForReplay, {
			workspaceId,
			chatId,
			expectedStatus: "queued",
			queuedMessageId: queuedMessage._id,
		}),
	);
	const replay = await asOwner.mutation(
		api.assistantQueuedMessageAcceptances.acceptQueuedUserMessageAndStartRun,
		{
			workspaceId,
			chatId,
			queuedMessageId: claimedMessage._id,
			claimVersion: claimedMessage.claimVersion,
			projectId: null,
			settings: DEFAULT_CHAT_SETTINGS,
			message: {
				id: claimedMessage.messageId,
				role: "user",
				partsJson: JSON.stringify([
					{ type: "text", text: claimedMessage.text },
				]),
				text: claimedMessage.text,
				createdAt: 3_000,
			},
			run: {
				producer: "convex",
				assistantMessageId: "assistant-replay-generation",
				admissionReservationId: await reserveChatTurn(asOwner),
				job: {
					...backgroundJob,
					messagesJson: JSON.stringify([
						{
							id: "assistant-before-replay",
							role: "assistant",
							parts: [
								{
									type: "reasoning",
									text: "Prior reasoning summary",
									providerMetadata: {
										openai: {
											itemId: "rs_before_replay",
											reasoningEncryptedContent: "encrypted-replay",
										},
									},
								},
								{
									type: "text",
									text: "Prior answer",
									providerMetadata: {
										openai: { itemId: "msg_before_replay" },
									},
								},
							],
						},
						{
							id: claimedMessage.messageId,
							role: "user",
							parts: [{ type: "text", text: claimedMessage.text }],
						},
					]),
				},
			},
		},
	);
	const replayJobMessages = await t.run(async (ctx) => {
		const job = await ctx.db
			.query("assistantRunJobs")
			.withIndex("by_runId", (q) => q.eq("runId", replay.run._id))
			.unique();
		return JSON.parse(
			job ? await readChatPayload(ctx, job.messages) : "[]",
		) as Array<{
			parts: Array<{
				text?: string;
				providerMetadata?: {
					openai?: {
						itemId?: string;
						reasoningEncryptedContent?: string;
					};
				};
			}>;
		}>;
	});
	expect(replayJobMessages[0]?.parts).toMatchObject([
		{
			text: "Prior reasoning summary",
			providerMetadata: {
				openai: { reasoningEncryptedContent: "encrypted-replay" },
			},
		},
		{ text: "Prior answer" },
	]);
	expect(replayJobMessages[0]?.parts[0]?.providerMetadata?.openai?.itemId).toBe(
		"rs_before_replay",
	);
	expect(
		replayJobMessages[0]?.parts[1]?.providerMetadata?.openai?.itemId,
	).toBeUndefined();
	await t.mutation(internal.assistantRunBackgroundState.fail, {
		runId: replay.run._id,
		assistantMessageId: replay.run.assistantMessageId,
		errorText: "End replay test.",
	});
	vi.useRealTimers();
});

test("background start distinguishes malformed message JSON from invalid shape", async () => {
	const { asOwner, workspaceId } = await createWorkspace();
	const chatId = "chat-background-invalid-messages";
	await createChat({ asOwner, chatId, workspaceId });
	const admissionReservationId = await reserveChatTurn(asOwner);
	const startWithMessagesJson = (messagesJson: string) =>
		asOwner.mutation(api.assistantRunBackground.start, {
			workspaceId,
			chatId,
			assistantMessageId: "msg-assistant-invalid-messages",
			admissionReservationId,
			policy: "reject",
			job: { ...backgroundJob, messagesJson },
		});

	await expect(startWithMessagesJson("{")).rejects.toThrow(
		"Assistant run messages must be valid JSON.",
	);
	await expect(startWithMessagesJson("{}")).rejects.toThrow(
		"Assistant run messages must be an array.",
	);
});

test("background admission reservations are bound to their authenticated owner", async () => {
	vi.useFakeTimers();
	const { asOwner, t, workspaceId } = await createWorkspace();
	const chatId = "chat-background-admission-owner";
	await createChat({ asOwner, chatId, workspaceId });
	const admissionReservationId = await reserveChatTurn(asOwner);
	const asIntruder = t.withIdentity({
		...ownerIdentity,
		subject: "intruder-subject",
		tokenIdentifier: "test|intruder",
	});

	await expect(
		asIntruder.mutation(api.assistantRunBackground.start, {
			workspaceId,
			chatId,
			assistantMessageId: "msg-assistant-intruder",
			admissionReservationId,
			policy: "reject",
			job: backgroundJob,
		}),
	).rejects.toThrow("Assistant generation admission reservation is invalid.");

	await expect(
		asOwner.mutation(api.assistantRunBackground.start, {
			workspaceId,
			chatId,
			assistantMessageId: "msg-assistant-owner",
			admissionReservationId,
			policy: "reject",
			job: backgroundJob,
		}),
	).resolves.toMatchObject({ producer: "convex", status: "running" });
	vi.useRealTimers();
});

test("removeOrphanedRun deletes runtime after its chat is gone", async () => {
	const { asOwner, t, workspaceId } = await createWorkspace();
	await createChat({ asOwner, chatId: "chat-orphan-runtime", workspaceId });
	const run = await startRunWithSnapshots({
		asOwner,
		chatId: "chat-orphan-runtime",
		workspaceId,
	});

	await t.run(async (ctx) => {
		await ctx.db.delete(run.chatId);
	});

	const result = await t.mutation(internal.assistantRuns.removeOrphanedRun, {
		runId: run._id,
	});

	expect(result).toEqual({ deleted: true, hasMore: false });
	const rows = await t.run(async (ctx) => ({
		events: await ctx.db
			.query("assistantRunEvents")
			.withIndex("by_runId_and_eventIndex", (q) => q.eq("runId", run._id))
			.take(1),
		run: await ctx.db.get(run._id),
		streams: await ctx.db
			.query("chatActiveStreams")
			.withIndex("by_runId", (q) => q.eq("runId", run._id))
			.take(1),
		toolCalls: await ctx.db
			.query("chatToolCalls")
			.withIndex("by_runId", (q) => q.eq("runId", run._id))
			.take(1),
	}));

	expect(rows.events).toHaveLength(0);
	expect(rows.run).toBeNull();
	expect(rows.streams).toHaveLength(0);
	expect(rows.toolCalls).toHaveLength(0);
});

test("removeOrphanedRun leaves runtime when its chat is active", async () => {
	const { asOwner, t, workspaceId } = await createWorkspace();
	await createChat({ asOwner, chatId: "chat-active-runtime", workspaceId });
	const run = await startRunWithSnapshots({
		asOwner,
		chatId: "chat-active-runtime",
		workspaceId,
	});

	const result = await t.mutation(internal.assistantRuns.removeOrphanedRun, {
		runId: run._id,
	});

	expect(result).toEqual({ deleted: false, hasMore: false });
	expect(await t.run((ctx) => ctx.db.get(run._id))).not.toBeNull();
});

test("assistant run events record ordered stream lifecycle", async () => {
	const { asOwner, workspaceId } = await createWorkspace();
	await createChat({ asOwner, chatId: "chat-events", workspaceId });
	const run = await startRunWithSnapshots({
		asOwner,
		chatId: "chat-events",
		workspaceId,
	});

	await asOwner.mutation(api.chatToolCalls.finishActiveStreamToolCall, {
		workspaceId,
		chatId: "chat-events",
		runId: run._id,
		assistantMessageId: run.assistantMessageId,
		toolCallId: "tool-call-1",
		status: "completed",
		outputJson: JSON.stringify({ result: "found" }),
	});
	await asOwner.mutation(api.assistantRuns.finishAssistantRun, {
		runId: run._id,
		assistantMessageId: run.assistantMessageId,
	});

	const events = await asOwner.query(
		api.assistantRunEvents.listRunEventsAfter,
		{
			runId: run._id,
		},
	);

	expect(events.map((eventRecord) => eventRecord.eventIndex)).toEqual([
		0, 1, 2, 3, 4,
	]);
	expect(events.map((eventRecord) => eventRecord.event.type)).toEqual([
		"run.started",
		"assistant.message.started",
		"tool.started",
		"tool.completed",
		"run.completed",
	]);

	const resumedEvents = await asOwner.query(
		api.assistantRunEvents.listRunEventsAfter,
		{
			runId: run._id,
			afterEventIndex: 1,
			limit: 2,
		},
	);
	expect(resumedEvents.map((eventRecord) => eventRecord.event.type)).toEqual([
		"tool.started",
		"tool.completed",
	]);
});

test("finishAssistantRun deletes all snapshots for runId without batch caps", async () => {
	const { asOwner, t, workspaceId } = await createWorkspace();
	await createChat({ asOwner, chatId: "chat-complete-many", workspaceId });
	const run = await asOwner.mutation(api.assistantRuns.startAssistantRun, {
		workspaceId,
		chatId: "chat-complete-many",
		assistantMessageId: "chat-complete-many-assistant-1",
		localCapabilitySession: null,
		model: "gpt-5",
		serviceTier: "auto",
		policy: "reject",
	});

	await t.run(async (ctx) => {
		for (let index = 0; index < 25; index += 1) {
			await ctx.db.insert("chatActiveStreams", {
				runId: run._id,
				chatId: run.chatId,
				assistantMessageId: run.assistantMessageId,
				content: await writeActiveStreamContent(ctx, {
					text: `Partial ${index}`,
					partsJson: JSON.stringify([
						{ type: "text", text: `Partial ${index}` },
					]),
				}),
				hasContent: true,
				updatedAt: 3_000 + index,
			});
		}

		for (let index = 0; index < 125; index += 1) {
			await ctx.db.insert("chatToolCalls", {
				contentId: await writeChatToolContent(ctx, {}),
				runId: run._id,
				chatId: run.chatId,
				toolCallId: `tool-call-${index}`,
				toolName: "search",
				status: "pending",
				createdAt: 4_000 + index,
				updatedAt: 4_000 + index,
			});
		}
	});

	await asOwner.mutation(api.assistantRuns.finishAssistantRun, {
		runId: run._id,
		assistantMessageId: run.assistantMessageId,
	});

	const snapshots = await t.run(async (ctx) => ({
		streams: await ctx.db
			.query("chatActiveStreams")
			.withIndex("by_runId", (q) => q.eq("runId", run._id))
			.take(1),
		toolCalls: await ctx.db
			.query("chatToolCalls")
			.withIndex("by_runId", (q) => q.eq("runId", run._id))
			.take(1),
	}));
	expect(snapshots.streams).toHaveLength(0);
	expect(snapshots.toolCalls).toHaveLength(0);
	expect(await listRunEventTypes({ asOwner, runId: run._id })).toContain(
		"run.completed",
	);
});

test("failAssistantRun leaves no snapshots for runId", async () => {
	const { asOwner, t, workspaceId } = await createWorkspace();
	await createChat({ asOwner, chatId: "chat-fail", workspaceId });
	const run = await startRunWithSnapshots({
		asOwner,
		chatId: "chat-fail",
		workspaceId,
	});

	const failedRun = await asOwner.mutation(api.assistantRuns.failAssistantRun, {
		runId: run._id,
		assistantMessageId: run.assistantMessageId,
		errorText: "save failed",
	});

	expect(failedRun.status).toBe("failed");
	const snapshots = await t.run(async (ctx) => ({
		streams: await ctx.db
			.query("chatActiveStreams")
			.withIndex("by_runId", (q) => q.eq("runId", run._id))
			.take(10),
		toolCalls: await ctx.db
			.query("chatToolCalls")
			.withIndex("by_runId", (q) => q.eq("runId", run._id))
			.take(10),
	}));
	expect(snapshots.streams).toHaveLength(0);
	expect(snapshots.toolCalls).toHaveLength(0);
	const failedChat = (
		await asOwner.query(api.chats.list, { workspaceId })
	).find((chat) => chat.chatId === "chat-fail");
	expect(failedChat).toBeDefined();
	expect(failedChat?.unreadAssistantCompletedAt).toBeUndefined();
	expect(await listRunEventTypes({ asOwner, runId: run._id })).toContain(
		"run.failed",
	);
});

test("finishStoppedAssistantRun leaves no snapshots for runId", async () => {
	const { asOwner, t, workspaceId } = await createWorkspace();
	await createChat({ asOwner, chatId: "chat-stop", workspaceId });
	const run = await startRunWithSnapshots({
		asOwner,
		chatId: "chat-stop",
		workspaceId,
	});

	await asOwner.mutation(api.assistantRuns.requestStopAssistantRun, {
		runId: run._id,
		assistantMessageId: run.assistantMessageId,
	});
	const stoppedRun = await asOwner.mutation(
		api.assistantRuns.finishStoppedAssistantRun,
		{
			workspaceId,
			chatId: "chat-stop",
			runId: run._id,
			assistantMessageId: run.assistantMessageId,
		},
	);

	expect(stoppedRun.status).toBe("stopped");
	const snapshots = await t.run(async (ctx) => ({
		streams: await ctx.db
			.query("chatActiveStreams")
			.withIndex("by_runId", (q) => q.eq("runId", run._id))
			.take(10),
		toolCalls: await ctx.db
			.query("chatToolCalls")
			.withIndex("by_runId", (q) => q.eq("runId", run._id))
			.take(10),
	}));
	expect(snapshots.streams).toHaveLength(0);
	expect(snapshots.toolCalls).toHaveLength(0);
	expect(await listRunEventTypes({ asOwner, runId: run._id })).toContain(
		"run.stopped",
	);
});

test("failed run terminal re-entry does not pause a newer run queue", async () => {
	const { asOwner, t, workspaceId } = await createWorkspace();
	const chatId = "chat-failed-reentry-new-generation";
	await createChat({ asOwner, chatId, workspaceId });
	const runA = await startRunWithSnapshots({ asOwner, chatId, workspaceId });
	await asOwner.mutation(api.assistantRuns.failAssistantRun, {
		runId: runA._id,
		assistantMessageId: runA.assistantMessageId,
		errorText: "generation A failed",
	});
	const runB = await asOwner.mutation(api.assistantRuns.startAssistantRun, {
		workspaceId,
		chatId,
		assistantMessageId: `${chatId}-assistant-2`,
		localCapabilitySession: null,
		model: "gpt-5",
		serviceTier: "auto",
		policy: "reject",
	});
	const queuedForB = await asOwner.mutation(
		api.assistantQueuedMessages.enqueueForActiveRun,
		{
			workspaceId,
			chatId,
			runId: runB._id,
			message: queuedMessageInput("queued-b", "Keep queued for B"),
		},
	);

	await asOwner.mutation(api.assistantRuns.failAssistantRun, {
		runId: runA._id,
		assistantMessageId: runA.assistantMessageId,
		errorText: "duplicate terminal callback",
	});

	await expect(
		t.run((ctx) => ctx.db.get(queuedForB._id)),
	).resolves.toMatchObject({
		runId: runB._id,
		status: "queued",
	});
});

test("stopped run terminal re-entry does not pause a newer run queue", async () => {
	const { asOwner, t, workspaceId } = await createWorkspace();
	const chatId = "chat-stopped-reentry-new-generation";
	await createChat({ asOwner, chatId, workspaceId });
	const runA = await startRunWithSnapshots({ asOwner, chatId, workspaceId });
	await asOwner.mutation(api.assistantRuns.requestStopAssistantRun, {
		runId: runA._id,
		assistantMessageId: runA.assistantMessageId,
	});
	await asOwner.mutation(api.assistantRuns.finishStoppedAssistantRun, {
		workspaceId,
		chatId,
		runId: runA._id,
		assistantMessageId: runA.assistantMessageId,
	});
	const runB = await asOwner.mutation(api.assistantRuns.startAssistantRun, {
		workspaceId,
		chatId,
		assistantMessageId: `${chatId}-assistant-2`,
		localCapabilitySession: null,
		model: "gpt-5",
		serviceTier: "auto",
		policy: "reject",
	});
	const queuedForB = await asOwner.mutation(
		api.assistantQueuedMessages.enqueueForActiveRun,
		{
			workspaceId,
			chatId,
			runId: runB._id,
			message: queuedMessageInput("queued-b", "Keep queued for B"),
		},
	);

	await asOwner.mutation(api.assistantRuns.finishStoppedAssistantRun, {
		workspaceId,
		chatId,
		runId: runA._id,
		assistantMessageId: runA.assistantMessageId,
	});

	await expect(
		t.run((ctx) => ctx.db.get(queuedForB._id)),
	).resolves.toMatchObject({
		runId: runB._id,
		status: "queued",
	});
});

test("stopping a replay run pauses queued work from the preceding run", async () => {
	const { asOwner, workspaceId } = await createWorkspace();
	const chatId = "chat-stop-cross-generation-queue";
	await createChat({ asOwner, chatId, workspaceId });
	const firstRun = await startRunWithSnapshots({
		asOwner,
		chatId,
		workspaceId,
	});
	const firstQueuedMessage = await asOwner.mutation(
		api.assistantQueuedMessages.enqueueForActiveRun,
		{
			workspaceId,
			chatId,
			runId: firstRun._id,
			message: queuedMessageInput("queued-a", "Queued A"),
		},
	);
	const remainingQueuedMessage = await asOwner.mutation(
		api.assistantQueuedMessages.enqueueForActiveRun,
		{
			workspaceId,
			chatId,
			runId: firstRun._id,
			message: queuedMessageInput("queued-b", "Queued B"),
		},
	);
	await asOwner.mutation(api.assistantRuns.finishAssistantRun, {
		runId: firstRun._id,
		assistantMessageId: firstRun.assistantMessageId,
	});
	const claimedMessage = requireClaimedReplay(
		await asOwner.mutation(api.assistantQueuedMessages.claimForReplay, {
			workspaceId,
			chatId,
			expectedStatus: "queued",
			queuedMessageId: firstQueuedMessage._id,
		}),
	);
	const replay = await asOwner.mutation(
		api.assistantQueuedMessageAcceptances.acceptQueuedUserMessageAndStartRun,
		{
			workspaceId,
			chatId,
			queuedMessageId: claimedMessage._id,
			claimVersion: claimedMessage.claimVersion,
			projectId: null,
			settings: DEFAULT_CHAT_SETTINGS,
			message: {
				id: claimedMessage.messageId,
				role: "user",
				partsJson: JSON.stringify([
					{ type: "text", text: claimedMessage.text },
				]),
				text: claimedMessage.text,
				createdAt: 3_000,
			},
			run: {
				producer: "web",
				assistantMessageId: `${chatId}-assistant-2`,
				localCapabilitySession: null,
				model: "gpt-5",
				serviceTier: "auto",
			},
		},
	);

	await asOwner.mutation(api.assistantRuns.requestStopAssistantRun, {
		runId: replay.run._id,
		assistantMessageId: replay.run.assistantMessageId,
	});
	await asOwner.mutation(api.assistantRuns.finishStoppedAssistantRun, {
		workspaceId,
		chatId,
		runId: replay.run._id,
		assistantMessageId: replay.run.assistantMessageId,
	});

	const queuedMessages = await asOwner.query(
		api.assistantQueuedMessages.listQueuedForChat,
		{ workspaceId, chatId },
	);
	expect(queuedMessages).toHaveLength(1);
	expect(queuedMessages[0]).toMatchObject({
		_id: remainingQueuedMessage._id,
		runId: firstRun._id,
		status: "paused",
	});
	expectUnclaimedQueueRow(queuedMessages[0], "paused");

	await expect(
		asOwner.mutation(api.assistantQueuedMessages.claimForReplay, {
			workspaceId,
			chatId,
			expectedStatus: "queued",
			queuedMessageId: remainingQueuedMessage._id,
		}),
	).resolves.toEqual({ status: "unavailable" });
});

test("finishStoppedAssistantRun terminal re-entry only cleans run-scoped runtime", async () => {
	const { asOwner, t, workspaceId } = await createWorkspace();
	await createChat({ asOwner, chatId: "chat-stop-stale-queue", workspaceId });
	const run = await startRunWithSnapshots({
		asOwner,
		chatId: "chat-stop-stale-queue",
		workspaceId,
	});

	const claimedQueuedMessage = await asOwner.mutation(
		api.assistantQueuedMessages.enqueueForActiveRun,
		{
			workspaceId,
			chatId: "chat-stop-stale-queue",
			runId: run._id,
			message: queuedMessageInput("queued-1", "Queued"),
		},
	);
	await asOwner.mutation(api.assistantQueuedMessages.enqueueForActiveRun, {
		workspaceId,
		chatId: "chat-stop-stale-queue",
		runId: run._id,
		message: queuedMessageInput("queued-2", "Claimed"),
	});
	const claimedMessage = await asOwner.mutation(
		api.assistantQueuedMessages.claimForSteer,
		{ runId: run._id, queuedMessageId: claimedQueuedMessage._id },
	);
	if (!claimedMessage) {
		throw new Error("Expected queued message to be claimed.");
	}

	await asOwner.mutation(api.assistantRuns.requestStopAssistantRun, {
		runId: run._id,
		assistantMessageId: run.assistantMessageId,
	});
	await asOwner.mutation(api.assistantRuns.finishStoppedAssistantRun, {
		workspaceId,
		chatId: "chat-stop-stale-queue",
		runId: run._id,
		assistantMessageId: run.assistantMessageId,
	});
	await t.run(async (ctx) => {
		await ctx.db.insert("assistantQueuedMessages", {
			ownerTokenIdentifier: ownerIdentity.tokenIdentifier,
			workspaceId,
			chatId: run.chatId,
			runId: run._id,
			messageId: "stale-queued",
			text: "Stale queued",
			filesJson: "[]",
			requestBodyJson: createQueuedRequestBodyJson(),
			status: "queued",
			createdAt: 3_000,
			updatedAt: 3_000,
			claimVersion: 0,
		});
		await ctx.db.insert("assistantQueuedMessages", {
			ownerTokenIdentifier: ownerIdentity.tokenIdentifier,
			workspaceId,
			chatId: run.chatId,
			runId: run._id,
			messageId: "stale-claimed",
			text: "Stale claimed",
			filesJson: "[]",
			requestBodyJson: createQueuedRequestBodyJson(),
			status: "claimed",
			createdAt: 3_001,
			updatedAt: 3_001,
			claimVersion: 1,
			claimedAt: 3_001,
			claimOrigin: { status: "queued" },
		});
	});

	const stoppedRun = await asOwner.mutation(
		api.assistantRuns.finishStoppedAssistantRun,
		{
			workspaceId,
			chatId: "chat-stop-stale-queue",
			runId: run._id,
			assistantMessageId: run.assistantMessageId,
		},
	);

	expect(stoppedRun.status).toBe("stopped");
	const pausedRows = await t.run((ctx) =>
		ctx.db
			.query("assistantQueuedMessages")
			.withIndex("by_runId_and_status", (q) =>
				q.eq("runId", run._id).eq("status", "paused"),
			)
			.take(10),
	);
	expect(pausedRows.map((row) => row.messageId).sort()).toEqual([
		"queued-1",
		"queued-2",
	]);
	for (const row of pausedRows) {
		expectUnclaimedQueueRow(row, "paused");
	}
	const unchangedRows = await t.run(async (ctx) => [
		...(await ctx.db
			.query("assistantQueuedMessages")
			.withIndex("by_runId_and_status", (q) =>
				q.eq("runId", run._id).eq("status", "queued"),
			)
			.take(10)),
		...(await ctx.db
			.query("assistantQueuedMessages")
			.withIndex("by_runId_and_status", (q) =>
				q.eq("runId", run._id).eq("status", "claimed"),
			)
			.take(10)),
	]);
	expect(unchangedRows.map((row) => row.messageId).sort()).toEqual([
		"stale-claimed",
		"stale-queued",
	]);
});

test("waitForUserDecision terminal re-entry does not pause queued rows", async () => {
	const { asOwner, t, workspaceId } = await createWorkspace();
	await createChat({
		asOwner,
		chatId: "chat-terminal-wait-cleanup",
		workspaceId,
	});
	const run = await startRunWithSnapshots({
		asOwner,
		chatId: "chat-terminal-wait-cleanup",
		workspaceId,
	});

	await asOwner.mutation(api.assistantRuns.failAssistantRun, {
		runId: run._id,
		assistantMessageId: run.assistantMessageId,
		errorText: "failed",
	});
	await t.run(async (ctx) => {
		await ctx.db.insert("assistantQueuedMessages", {
			ownerTokenIdentifier: ownerIdentity.tokenIdentifier,
			workspaceId,
			chatId: run.chatId,
			runId: run._id,
			messageId: "stale-terminal-queued",
			text: "Stale queued",
			filesJson: "[]",
			requestBodyJson: createQueuedRequestBodyJson(),
			status: "queued",
			createdAt: 4_000,
			updatedAt: 4_000,
			claimVersion: 0,
		});
		await ctx.db.insert("assistantQueuedMessages", {
			ownerTokenIdentifier: ownerIdentity.tokenIdentifier,
			workspaceId,
			chatId: run.chatId,
			runId: run._id,
			messageId: "stale-terminal-claimed",
			text: "Stale claimed",
			filesJson: "[]",
			requestBodyJson: createQueuedRequestBodyJson(),
			status: "claimed",
			createdAt: 4_001,
			updatedAt: 4_001,
			claimVersion: 1,
			claimedAt: 4_001,
			claimOrigin: { status: "queued" },
		});
	});

	const failedRun = await asOwner.mutation(
		api.assistantRuns.waitForUserDecision,
		{
			runId: run._id,
			assistantMessageId: run.assistantMessageId,
			pendingDecision: userQuestionDecision(run.assistantMessageId, "Clarify?"),
		},
	);

	expect(failedRun.status).toBe("failed");
	const pausedRows = await t.run((ctx) =>
		ctx.db
			.query("assistantQueuedMessages")
			.withIndex("by_runId_and_status", (q) =>
				q.eq("runId", run._id).eq("status", "paused"),
			)
			.take(10),
	);
	expect(pausedRows).toEqual([]);
	const unchangedRows = await t.run(async (ctx) => [
		...(await ctx.db
			.query("assistantQueuedMessages")
			.withIndex("by_runId_and_status", (q) =>
				q.eq("runId", run._id).eq("status", "queued"),
			)
			.take(10)),
		...(await ctx.db
			.query("assistantQueuedMessages")
			.withIndex("by_runId_and_status", (q) =>
				q.eq("runId", run._id).eq("status", "claimed"),
			)
			.take(10)),
	]);
	expect(unchangedRows.map((row) => row.messageId).sort()).toEqual([
		"stale-terminal-claimed",
		"stale-terminal-queued",
	]);
});

test("supersede stops old run and deletes old snapshots before creating new run", async () => {
	const { asOwner, t, workspaceId } = await createWorkspace();
	await createChat({ asOwner, chatId: "chat-supersede", workspaceId });
	const oldRun = await startRunWithSnapshots({
		asOwner,
		chatId: "chat-supersede",
		workspaceId,
	});

	const newRun = await asOwner.mutation(api.assistantRuns.startAssistantRun, {
		workspaceId,
		chatId: "chat-supersede",
		assistantMessageId: "chat-supersede-assistant-2",
		localCapabilitySession: null,
		model: "gpt-5",
		serviceTier: "auto",
		policy: "supersede",
	});

	expect(newRun._id).not.toBe(oldRun._id);
	const rows = await t.run(async (ctx) => ({
		oldRun: await ctx.db.get(oldRun._id),
		oldStreams: await ctx.db
			.query("chatActiveStreams")
			.withIndex("by_runId", (q) => q.eq("runId", oldRun._id))
			.take(10),
		oldToolCalls: await ctx.db
			.query("chatToolCalls")
			.withIndex("by_runId", (q) => q.eq("runId", oldRun._id))
			.take(10),
	}));

	expect(rows.oldRun?.status).toBe("stopped");
	expect(rows.oldRun?.stopReason).toBe("superseded");
	expect(rows.oldStreams).toHaveLength(0);
	expect(rows.oldToolCalls).toHaveLength(0);

	const oldRunEvents = await asOwner.query(
		api.assistantRunEvents.listRunEventsAfter,
		{
			runId: oldRun._id,
		},
	);
	expect(oldRunEvents.at(-1)?.event).toEqual({
		type: "run.stopped",
		stopReason: "superseded",
	});
});

test("assistant runs reject concurrent starts instead of leaving two active runs", async () => {
	const { asOwner, t, workspaceId } = await createWorkspace();
	await createChat({ asOwner, chatId: "chat-concurrent", workspaceId });
	const oldRun = await startRunWithSnapshots({
		asOwner,
		chatId: "chat-concurrent",
		workspaceId,
	});

	await expect(
		asOwner.mutation(api.assistantRuns.startAssistantRun, {
			workspaceId,
			chatId: "chat-concurrent",
			assistantMessageId: "chat-concurrent-assistant-2",
			localCapabilitySession: null,
			model: "gpt-5",
			serviceTier: "auto",
			policy: "reject",
		}),
	).rejects.toThrow("Chat already has an active assistant run.");

	const attachableRun = await asOwner.query(
		api.assistantRuns.getAttachableRun,
		{
			workspaceId,
			chatId: "chat-concurrent",
		},
	);
	const rows = await t.run(async (ctx) => ({
		oldRun: await ctx.db.get(oldRun._id),
		oldStreams: await ctx.db
			.query("chatActiveStreams")
			.withIndex("by_runId", (q) => q.eq("runId", oldRun._id))
			.take(10),
		oldToolCalls: await ctx.db
			.query("chatToolCalls")
			.withIndex("by_runId", (q) => q.eq("runId", oldRun._id))
			.take(10),
	}));

	expect(attachableRun?._id).toBe(oldRun._id);
	expect(rows.oldRun?.status).toBe("running");
	expect(rows.oldRun?.stopReason).toBeUndefined();
	expect(rows.oldStreams).toHaveLength(1);
	expect(rows.oldToolCalls).toHaveLength(1);
	expect(await listRunEventTypes({ asOwner, runId: oldRun._id })).not.toContain(
		"run.stopped",
	);
});

test("attachable runs expose their bound local capability and pending tool input", async () => {
	const { asOwner, workspaceId } = await createWorkspace();
	const chatId = "chat-local-capability-recovery";
	await createChat({ asOwner, chatId, workspaceId });
	const localCapabilitySession = {
		id: "capability-1",
		label: "graneri",
	};
	const run = await asOwner.mutation(api.assistantRuns.startAssistantRun, {
		workspaceId,
		chatId,
		assistantMessageId: `${chatId}-assistant-1`,
		localCapabilitySession,
		model: "gpt-5",
		policy: "reject",
		serviceTier: "auto",
	});
	await asOwner.mutation(api.chats.startActiveStream, {
		workspaceId,
		chatId,
		runId: run._id,
		assistantMessageId: run.assistantMessageId,
	});
	await asOwner.mutation(api.chatToolCalls.startActiveStreamToolCall, {
		workspaceId,
		chatId,
		runId: run._id,
		assistantMessageId: run.assistantMessageId,
		inputJson: JSON.stringify({ relativePath: ".", rootIndex: 0 }),
		toolCallId: "local-tool-1",
		toolName: "list_local_directory",
	});

	const attachableRun = await asOwner.query(
		api.assistantRuns.getAttachableRun,
		{ workspaceId, chatId },
	);

	expect(attachableRun?.localCapabilitySession).toEqual(localCapabilitySession);
	expect(attachableRun?.pendingLocalCapabilityToolCalls).toEqual([
		{
			inputJson: JSON.stringify({ relativePath: ".", rootIndex: 0 }),
			toolCallId: "local-tool-1",
			toolName: "list_local_directory",
		},
	]);
});

test("attachable run query fails closed when multiple active runs exist", async () => {
	const { asOwner, t, workspaceId } = await createWorkspace();
	await createChat({ asOwner, chatId: "chat-multiple-active", workspaceId });
	const run = await startRunWithSnapshots({
		asOwner,
		chatId: "chat-multiple-active",
		workspaceId,
	});

	await t.run(async (ctx) => {
		await ctx.db.insert("assistantRuns", {
			localCapabilitySession: null,
			ownerTokenIdentifier: ownerIdentity.tokenIdentifier,
			workspaceId,
			chatId: run.chatId,
			assistantMessageId: "chat-multiple-active-assistant-2",
			producer: "web",
			status: "waiting_for_user",
			model: "gpt-5",
			reasoningEffort: undefined,
			serviceTier: "auto",
			phase: undefined,
			pendingDecision: userQuestionDecision(
				"chat-multiple-active-assistant-2",
				"Choose a scope.",
			),
			stopReason: undefined,
			errorText: undefined,
			startedAt: run.startedAt + 1,
			updatedAt: run.updatedAt + 1,
			finishedAt: undefined,
		});
	});

	await expect(
		asOwner.query(api.assistantRuns.getAttachableRun, {
			workspaceId,
			chatId: "chat-multiple-active",
		}),
	).rejects.toThrow("ASSISTANT_RUN_INVARIANT_VIOLATION");
	await expect(
		asOwner.query(api.assistantRuns.getActiveRunStatus, {
			workspaceId,
			chatId: "chat-multiple-active",
		}),
	).rejects.toThrow("ASSISTANT_RUN_INVARIANT_VIOLATION");
	await expect(
		asOwner.query(api.assistantRuns.listActiveChatIds, {
			workspaceId,
		}),
	).rejects.toThrow("ASSISTANT_RUN_INVARIANT_VIOLATION");
});

test("attachable run query returns only non-terminal runs", async () => {
	const { asOwner, workspaceId } = await createWorkspace();
	await createChat({ asOwner, chatId: "chat-attach", workspaceId });
	const run = await asOwner.mutation(api.assistantRuns.startAssistantRun, {
		workspaceId,
		chatId: "chat-attach",
		assistantMessageId: "chat-attach-assistant-1",
		localCapabilitySession: null,
		model: "gpt-5",
		serviceTier: "auto",
		policy: "reject",
	});

	const attachableRun = await asOwner.query(
		api.assistantRuns.getAttachableRun,
		{
			workspaceId,
			chatId: "chat-attach",
		},
	);
	expect(attachableRun?._id).toBe(run._id);

	await asOwner.mutation(api.assistantRuns.finishAssistantRun, {
		runId: run._id,
		assistantMessageId: run.assistantMessageId,
	});

	const terminalRun = await asOwner.query(api.assistantRuns.getAttachableRun, {
		workspaceId,
		chatId: "chat-attach",
	});
	expect(terminalRun).toBeNull();
});

test("active run queries are driven by non-terminal assistant runs", async () => {
	const { asOwner, workspaceId } = await createWorkspace();
	await createChat({ asOwner, chatId: "chat-active", workspaceId });
	const run = await asOwner.mutation(api.assistantRuns.startAssistantRun, {
		workspaceId,
		chatId: "chat-active",
		assistantMessageId: "chat-active-assistant-1",
		localCapabilitySession: null,
		model: "gpt-5",
		serviceTier: "auto",
		policy: "reject",
	});

	const activeStatus = await asOwner.query(
		api.assistantRuns.getActiveRunStatus,
		{
			workspaceId,
			chatId: "chat-active",
		},
	);
	const activeChatIds = await asOwner.query(
		api.assistantRuns.listActiveChatIds,
		{
			workspaceId,
		},
	);

	expect(activeStatus).toBe("streaming");
	expect(activeChatIds).toContain("chat-active");

	await asOwner.mutation(api.assistantRuns.finishAssistantRun, {
		runId: run._id,
		assistantMessageId: run.assistantMessageId,
	});

	const terminalStatus = await asOwner.query(
		api.assistantRuns.getActiveRunStatus,
		{
			workspaceId,
			chatId: "chat-active",
		},
	);
	const terminalChatIds = await asOwner.query(
		api.assistantRuns.listActiveChatIds,
		{
			workspaceId,
		},
	);

	expect(terminalStatus).toBeNull();
	expect(terminalChatIds).not.toContain("chat-active");
});

test("assistant runs durably wait for user questions", async () => {
	const { asOwner, workspaceId } = await createWorkspace();
	await createChat({ asOwner, chatId: "chat-decision", workspaceId });
	const run = await asOwner.mutation(api.assistantRuns.startAssistantRun, {
		workspaceId,
		chatId: "chat-decision",
		assistantMessageId: "chat-decision-assistant-1",
		localCapabilitySession: null,
		model: "gpt-5",
		serviceTier: "auto",
		policy: "reject",
	});
	await saveUserQuestion({
		asOwner,
		assistantMessageId: run.assistantMessageId,
		chatId: "chat-decision",
		question: "May I search Drive for the requested context?",
		workspaceId,
	});

	const waitingRun = await asOwner.mutation(
		api.assistantRuns.waitForUserDecision,
		{
			runId: run._id,
			assistantMessageId: run.assistantMessageId,
			phase: "selecting-source",
			pendingDecision: userQuestionDecision(
				run.assistantMessageId,
				"May I search Drive for the requested context?",
			),
		},
	);

	expect(waitingRun.status).toBe("waiting_for_user");
	expect(waitingRun.phase).toBe("selecting-source");
	expect(waitingRun.pendingDecision).toEqual({
		...userQuestionDecision(
			run.assistantMessageId,
			"May I search Drive for the requested context?",
		),
	});
	expect(await listRunEventTypes({ asOwner, runId: run._id })).toEqual([
		"run.started",
		"input.requested",
	]);

	const attachableRun = await asOwner.query(
		api.assistantRuns.getAttachableRun,
		{
			workspaceId,
			chatId: "chat-decision",
		},
	);
	expect(attachableRun?._id).toBe(run._id);

	await expect(
		asOwner.mutation(api.assistantRuns.finishAssistantRun, {
			runId: run._id,
			assistantMessageId: run.assistantMessageId,
		}),
	).rejects.toThrow("Assistant run cannot be completed.");
});

test("assistant runs preserve bounded choice questions in state and events", async () => {
	const { asOwner, workspaceId } = await createWorkspace();
	const chatId = "chat-choice-decision";
	await createChat({ asOwner, chatId, workspaceId });
	const run = await asOwner.mutation(api.assistantRuns.startAssistantRun, {
		workspaceId,
		chatId,
		assistantMessageId: "chat-choice-decision-assistant-1",
		localCapabilitySession: null,
		model: "gpt-5",
		serviceTier: "auto",
		policy: "reject",
	});
	const decision = {
		type: "user_question" as const,
		assistantMessageId: run.assistantMessageId,
		toolCallId: `${run.assistantMessageId}-question`,
		questions: [
			{
				id: "scope",
				question: "Which scope should I use?",
				options: [
					{ label: "Current note", description: "Use only the current note." },
					{ label: "All notes", description: "Use all available notes." },
				],
			},
		],
	};
	await asOwner.mutation(api.chats.saveMessage, {
		projectId: null,
		settings: DEFAULT_CHAT_SETTINGS,
		workspaceId,
		chatId,
		message: {
			id: run.assistantMessageId,
			role: "assistant",
			partsJson: JSON.stringify([
				{
					type: "tool-request_user_input",
					toolCallId: decision.toolCallId,
					state: "input-available",
					input: { questions: decision.questions },
				},
			]),
			text: "",
			createdAt: 2_001,
		},
	});

	const waitingRun = await asOwner.mutation(
		api.assistantRuns.waitForUserDecision,
		{
			runId: run._id,
			assistantMessageId: run.assistantMessageId,
			pendingDecision: decision,
		},
	);
	const events = await asOwner.query(
		api.assistantRunEvents.listRunEventsAfter,
		{ runId: run._id },
	);

	expect(waitingRun.pendingDecision).toEqual(decision);
	expect(events.at(-1)?.event).toEqual({
		type: "input.requested",
		decision,
	});
});

test("assistant runs reject questions that do not match stored assistant input", async () => {
	const { asOwner, workspaceId } = await createWorkspace();
	await createChat({ asOwner, chatId: "chat-invalid-decision", workspaceId });
	const run = await asOwner.mutation(api.assistantRuns.startAssistantRun, {
		workspaceId,
		chatId: "chat-invalid-decision",
		assistantMessageId: "chat-invalid-decision-assistant-1",
		localCapabilitySession: null,
		model: "gpt-5",
		serviceTier: "auto",
		policy: "reject",
	});
	await saveUserQuestion({
		asOwner,
		assistantMessageId: run.assistantMessageId,
		chatId: "chat-invalid-decision",
		question: "Which notes should I search?",
		workspaceId,
	});

	await expect(
		asOwner.mutation(api.assistantRuns.waitForUserDecision, {
			runId: run._id,
			assistantMessageId: run.assistantMessageId,
			pendingDecision: userQuestionDecision(
				run.assistantMessageId,
				"A client-modified question",
			),
		}),
	).rejects.toThrow("Stored assistant question does not match");

	const savedRun = await asOwner.query(api.assistantRuns.getAttachableRun, {
		workspaceId,
		chatId: "chat-invalid-decision",
	});
	expect(savedRun?.status).toBe("running");
});

test("a tool answer resolves the question without appending a user message", async () => {
	const { asOwner, t, workspaceId } = await createWorkspace();
	await createChat({ asOwner, chatId: "chat-append-decision", workspaceId });
	const run = await asOwner.mutation(api.assistantRuns.startAssistantRun, {
		workspaceId,
		chatId: "chat-append-decision",
		assistantMessageId: "chat-append-decision-assistant-1",
		localCapabilitySession: null,
		model: "gpt-5",
		serviceTier: "auto",
		policy: "reject",
	});
	await asOwner.mutation(api.chats.startActiveStream, {
		workspaceId,
		chatId: "chat-append-decision",
		runId: run._id,
		assistantMessageId: run.assistantMessageId,
	});
	await saveUserQuestion({
		asOwner,
		assistantMessageId: run.assistantMessageId,
		chatId: "chat-append-decision",
		question: "Which scope should I use?",
		workspaceId,
	});
	await asOwner.mutation(api.assistantRuns.waitForUserDecision, {
		runId: run._id,
		assistantMessageId: run.assistantMessageId,
		pendingDecision: userQuestionDecision(
			run.assistantMessageId,
			"Which scope should I use?",
		),
	});
	const userMessageIdsBeforeAnswer = await t.run(async (ctx) =>
		(await ctx.db.query("chatMessages").collect())
			.filter((message) => message.role === "user")
			.map((message) => message.messageId),
	);
	await asOwner.mutation(api.assistantRunQuestionAnswers.answer, {
		workspaceId,
		chatId: "chat-append-decision",
		runId: run._id,
		nextAssistantMessageId: "chat-append-decision-assistant-2",
		answer: "> Which scope should I use?\nUse all notes.",
	});

	const resumedRun = await asOwner.query(api.assistantRuns.getAttachableRun, {
		workspaceId,
		chatId: "chat-append-decision",
	});

	expect(resumedRun).toMatchObject({
		status: "running",
		assistantMessageId: "chat-append-decision-assistant-2",
	});
	if (!resumedRun) {
		throw new Error("Expected the answered assistant run to remain active.");
	}
	expect(resumedRun.pendingDecision).toBeUndefined();
	expect(
		await t.run(async (ctx) =>
			ctx.db
				.query("chatActiveStreams")
				.withIndex("by_runId", (q) => q.eq("runId", run._id))
				.unique(),
		),
	).toBeNull();
	const persistedMessages = await t.run(async (ctx) => {
		const chat = await ctx.db.get(resumedRun.chatId);
		return chat
			? await ctx.db
					.query("chatMessages")
					.withIndex("by_chatId", (q) => q.eq("chatId", chat._id))
					.collect()
			: [];
	});
	const resolvedQuestion = persistedMessages.find(
		(message) => message.messageId === run.assistantMessageId,
	);
	expect(
		persistedMessages
			.filter((message) => message.role === "user")
			.map((message) => message.messageId),
	).toEqual(userMessageIdsBeforeAnswer);
	expect(
		JSON.parse(
			await t.run(async (ctx) =>
				resolvedQuestion
					? (await hydrateChatMessage(ctx, resolvedQuestion)).partsJson
					: "[]",
			),
		),
	).toEqual([
		expect.objectContaining({
			state: "output-available",
			output: {
				answer: "> Which scope should I use?\nUse all notes.",
			},
		}),
	]);
	expect(await listRunEventTypes({ asOwner, runId: run._id })).toEqual([
		"run.started",
		"assistant.message.started",
		"input.requested",
		"input.resolved",
	]);
	const events = await asOwner.query(
		api.assistantRunEvents.listRunEventsAfter,
		{ runId: run._id },
	);
	expect(events.at(-1)?.event).toEqual({
		type: "input.resolved",
		resolution: {
			type: "user_question",
			answer: "> Which scope should I use?\nUse all notes.",
		},
	});
});

test("stopping a waiting-for-user run clears the pending decision", async () => {
	const { asOwner, workspaceId } = await createWorkspace();
	await createChat({ asOwner, chatId: "chat-stop-decision", workspaceId });
	const run = await asOwner.mutation(api.assistantRuns.startAssistantRun, {
		workspaceId,
		chatId: "chat-stop-decision",
		assistantMessageId: "chat-stop-decision-assistant-1",
		localCapabilitySession: null,
		model: "gpt-5",
		serviceTier: "auto",
		policy: "reject",
	});
	await saveUserQuestion({
		asOwner,
		assistantMessageId: run.assistantMessageId,
		chatId: "chat-stop-decision",
		question: "Which notes should I search?",
		workspaceId,
	});
	await asOwner.mutation(api.assistantRuns.waitForUserDecision, {
		runId: run._id,
		assistantMessageId: run.assistantMessageId,
		pendingDecision: userQuestionDecision(
			run.assistantMessageId,
			"Which notes should I search?",
		),
	});

	const stoppingRun = await asOwner.mutation(
		api.assistantRuns.requestStopAssistantRun,
		{
			runId: run._id,
			assistantMessageId: run.assistantMessageId,
			stopReason: "user_requested",
		},
	);
	expect(stoppingRun.status).toBe("stopping");
	expect(stoppingRun.pendingDecision).toBeUndefined();

	const stoppedRun = await asOwner.mutation(
		api.assistantRuns.finishStoppedAssistantRun,
		{
			workspaceId,
			chatId: "chat-stop-decision",
			runId: run._id,
			assistantMessageId: run.assistantMessageId,
		},
	);
	expect(stoppedRun.status).toBe("stopped");
	expect(stoppedRun.pendingDecision).toBeUndefined();
	expect(await listRunEventTypes({ asOwner, runId: run._id })).toEqual([
		"run.started",
		"input.requested",
		"run.stopped",
	]);
});

test("cleanupExpiredAssistantRuns fails stale running runs and deletes snapshots", async () => {
	const { asOwner, t, workspaceId } = await createWorkspace();
	await createChat({ asOwner, chatId: "chat-expired", workspaceId });
	const run = await startRunWithSnapshots({
		asOwner,
		chatId: "chat-expired",
		workspaceId,
	});

	await t.run(async (ctx) => {
		await ctx.db.patch(run._id, {
			updatedAt: 1,
		});
		const stream = await ctx.db
			.query("chatActiveStreams")
			.withIndex("by_runId", (q) => q.eq("runId", run._id))
			.unique();

		if (!stream) {
			throw new Error("Expected active stream snapshot.");
		}

		await ctx.db.patch(stream._id, {
			updatedAt: 1,
		});
	});

	const result = await t.mutation(
		internal.assistantRuns.cleanupExpiredAssistantRuns,
		{ scheduleContinuation: false },
	);

	expect(result.expired).toBe(1);
	const rows = await t.run(async (ctx) => ({
		run: await ctx.db.get(run._id),
		streams: await ctx.db
			.query("chatActiveStreams")
			.withIndex("by_runId", (q) => q.eq("runId", run._id))
			.take(1),
		toolCalls: await ctx.db
			.query("chatToolCalls")
			.withIndex("by_runId", (q) => q.eq("runId", run._id))
			.take(1),
	}));
	expect(rows.run?.status).toBe("failed");
	expect(rows.run?.errorText).toBe(
		"Assistant run expired after its stream producer stopped.",
	);
	expect(rows.streams).toHaveLength(0);
	expect(rows.toolCalls).toHaveLength(0);
	expect(await listRunEventTypes({ asOwner, runId: run._id })).toContain(
		"run.failed",
	);
});

test("cleanupExpiredAssistantRuns processes stale runs in bounded batches", async () => {
	const { asOwner, t, workspaceId } = await createWorkspace();
	const runs: Array<Id<"assistantRuns">> = [];

	for (let index = 0; index < 9; index += 1) {
		const chatId = `chat-expired-batch-${index}`;
		await createChat({ asOwner, chatId, workspaceId });
		const run = await startRunWithSnapshots({ asOwner, chatId, workspaceId });
		runs.push(run._id);
	}

	await t.run(async (ctx) => {
		for (const runId of runs) {
			await ctx.db.patch(runId, {
				updatedAt: 1,
			});
			const stream = await ctx.db
				.query("chatActiveStreams")
				.withIndex("by_runId", (q) => q.eq("runId", runId))
				.unique();

			if (!stream) {
				throw new Error("Expected active stream snapshot.");
			}

			await ctx.db.patch(stream._id, {
				updatedAt: 1,
			});
		}
	});

	const firstResult = await t.mutation(
		internal.assistantRuns.cleanupExpiredAssistantRuns,
		{ scheduleContinuation: false },
	);

	expect(firstResult.checked).toBe(8);
	expect(firstResult.expired).toBe(8);
	expect(firstResult.hasMore).toBe(true);

	const secondResult = await t.mutation(
		internal.assistantRuns.cleanupExpiredAssistantRuns,
		{ scheduleContinuation: false },
	);

	expect(secondResult.checked).toBeLessThanOrEqual(1);
	expect(secondResult.hasMore).toBe(false);
});

test("cleanupExpiredAssistantRuns keeps stale runs with fresh active stream snapshots", async () => {
	const { asOwner, t, workspaceId } = await createWorkspace();
	await createChat({ asOwner, chatId: "chat-fresh-stream", workspaceId });
	const run = await startRunWithSnapshots({
		asOwner,
		chatId: "chat-fresh-stream",
		workspaceId,
	});
	const freshStreamUpdatedAt = Date.now();

	await t.run(async (ctx) => {
		await ctx.db.patch(run._id, {
			updatedAt: 1,
		});
		const stream = await ctx.db
			.query("chatActiveStreams")
			.withIndex("by_runId", (q) => q.eq("runId", run._id))
			.unique();

		if (!stream) {
			throw new Error("Expected active stream snapshot.");
		}

		await ctx.db.patch(stream._id, {
			updatedAt: freshStreamUpdatedAt,
		});
	});

	const result = await t.mutation(
		internal.assistantRuns.cleanupExpiredAssistantRuns,
		{ scheduleContinuation: false },
	);

	expect(result.refreshed).toBe(1);
	const rows = await t.run(async (ctx) => ({
		run: await ctx.db.get(run._id),
		streams: await ctx.db
			.query("chatActiveStreams")
			.withIndex("by_runId", (q) => q.eq("runId", run._id))
			.take(1),
	}));
	expect(rows.run?.status).toBe("running");
	expect(rows.run?.updatedAt).toBe(freshStreamUpdatedAt);
	expect(rows.streams).toHaveLength(1);
});

test("cleanupExpiredAssistantRuns preserves waiting-for-user runs", async () => {
	const { asOwner, t, workspaceId } = await createWorkspace();
	await createChat({ asOwner, chatId: "chat-waiting-expired", workspaceId });
	const run = await asOwner.mutation(api.assistantRuns.startAssistantRun, {
		workspaceId,
		chatId: "chat-waiting-expired",
		assistantMessageId: "chat-waiting-expired-assistant-1",
		localCapabilitySession: null,
		model: "gpt-5",
		serviceTier: "auto",
		policy: "reject",
	});
	await saveUserQuestion({
		asOwner,
		assistantMessageId: run.assistantMessageId,
		chatId: "chat-waiting-expired",
		question: "Which notes should I search?",
		workspaceId,
	});
	await asOwner.mutation(api.assistantRuns.waitForUserDecision, {
		runId: run._id,
		assistantMessageId: run.assistantMessageId,
		pendingDecision: userQuestionDecision(
			run.assistantMessageId,
			"Which notes should I search?",
		),
	});
	await t.run(async (ctx) => {
		await ctx.db.patch(run._id, {
			updatedAt: 1,
		});
	});

	const result = await t.mutation(
		internal.assistantRuns.cleanupExpiredAssistantRuns,
		{ scheduleContinuation: false },
	);

	expect(result.expired).toBe(0);
	const savedRun = await t.run((ctx) => ctx.db.get(run._id));
	expect(savedRun?.status).toBe("waiting_for_user");
	expect(savedRun?.pendingDecision).toEqual(
		userQuestionDecision(
			run.assistantMessageId,
			"Which notes should I search?",
		),
	);
});

for (const transition of ["stop", "fail", "expire"] as const) {
	test(`${transition} preserves tool-only output exactly once`, async () => {
		const { asOwner, t, workspaceId } = await createWorkspace();
		const chatId = `tool-only-${transition}`;
		await createChat({ asOwner, chatId, workspaceId });
		const run = await startRunWithSnapshots({ asOwner, chatId, workspaceId });
		const partsJson = JSON.stringify([
			{
				type: "tool-search",
				toolCallId: "tool-call-1",
				state: "output-available",
				input: { query: "example" },
				output: { results: ["saved result"] },
			},
		]);
		await t.run(async (ctx) => {
			const stream = await ctx.db
				.query("chatActiveStreams")
				.withIndex("by_runId", (q) => q.eq("runId", run._id))
				.unique();
			const runningRun = await ctx.db.get(run._id);
			if (!stream || !runningRun) throw new Error("Expected active snapshot");
			await replaceAssistantRunStream(ctx, runningRun, {
				text: "",
				partsJson,
			});
			await ctx.db.patch(stream._id, { updatedAt: 1 });
		});
		if (transition === "stop") {
			await asOwner.mutation(api.assistantRuns.requestStopAssistantRun, {
				runId: run._id,
				assistantMessageId: run.assistantMessageId,
			});
			for (let attempt = 0; attempt < 2; attempt += 1) {
				await asOwner.mutation(api.assistantRuns.finishStoppedAssistantRun, {
					workspaceId,
					chatId,
					runId: run._id,
					assistantMessageId: run.assistantMessageId,
				});
			}
		} else if (transition === "fail") {
			await asOwner.mutation(api.assistantRuns.failAssistantRun, {
				runId: run._id,
				assistantMessageId: run.assistantMessageId,
				errorText: "Producer failed",
			});
		} else {
			await t.run(async (ctx) => {
				await ctx.db.patch(run._id, { updatedAt: 1 });
			});
			await t.mutation(internal.assistantRuns.cleanupExpiredAssistantRuns, {
				scheduleContinuation: false,
			});
		}
		const messages = await t.run(
			async (ctx) =>
				await ctx.db
					.query("chatMessages")
					.withIndex("by_chatId_and_messageId", (q) =>
						q.eq("chatId", run.chatId).eq("messageId", run.assistantMessageId),
					)
					.collect(),
		);
		expect(messages).toHaveLength(1);
		expect(
			await t.run(async (ctx) =>
				messages[0]
					? (await hydrateChatMessage(ctx, messages[0])).partsJson
					: undefined,
			),
		).toBe(partsJson);
		expect(JSON.parse(messages[0]?.metadataJson ?? "{}")).toEqual({
			interruptReason:
				transition === "stop"
					? "stopped"
					: transition === "fail"
						? "failed"
						: "expired",
			workDurationMs: expect.any(Number),
		});
	});
}
