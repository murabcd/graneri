import { DEFAULT_CHAT_SETTINGS } from "@workspace/ai/chat-settings";
import { convexTest } from "convex-test";
import { expect, test } from "vitest";
import { api } from "./_generated/api";
import type { Doc } from "./_generated/dataModel";
import { createQueuedRequestBodyJson } from "./assistantQueuedMessage.fixtures";
import schema from "./schema";
import { modules } from "./test.setup";

const ownerIdentity = {
	issuer: "https://graneri.test",
	subject: "owner-subject",
	tokenIdentifier: "test|owner",
	name: "Owner",
	email: "owner@example.com",
};

const createWebRun = async (
	chatId: string,
	localCapabilitySession: Doc<"assistantRuns">["localCapabilitySession"],
) => {
	const t = convexTest(schema, modules);
	const asOwner = t.withIdentity(ownerIdentity);
	const workspaceId = await t.run((ctx) =>
		ctx.db.insert("workspaces", {
			ownerTokenIdentifier: ownerIdentity.tokenIdentifier,
			name: "Workspace",
			normalizedName: "workspace",
			createdAt: 1_000,
			updatedAt: 1_000,
		}),
	);
	await asOwner.mutation(api.chats.saveMessage, {
		projectId: null,
		settings: DEFAULT_CHAT_SETTINGS,
		workspaceId,
		chatId,
		message: {
			id: "msg-user-1",
			role: "user",
			partsJson: JSON.stringify([{ type: "text", text: "Prompt" }]),
			text: "Prompt",
			createdAt: 2_000,
		},
	});
	const run = await asOwner.mutation(api.assistantRuns.startAssistantRun, {
		workspaceId,
		chatId,
		assistantMessageId: "stream-1",
		localCapabilitySession,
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

	const acceptSteer = async (messageId: string, text: string) => {
		const queuedMessage = await asOwner.mutation(
			api.assistantQueuedMessages.enqueueForActiveRun,
			{
				workspaceId,
				chatId,
				runId: run._id,
				message: {
					messageId,
					text,
					filesJson: "[]",
					requestBodyJson: createQueuedRequestBodyJson(),
				},
			},
		);
		const claimed = await asOwner.mutation(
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
				queuedMessageId: claimed._id,
				claimVersion: claimed.claimVersion,
				message: {
					id: messageId,
					role: "user",
					partsJson: JSON.stringify([{ type: "text", text }]),
					text,
					createdAt: 2_001,
				},
			},
		);
		return {
			queuedMessageId: claimed._id,
			claimVersion: claimed.claimVersion,
			messageId,
		};
	};

	return { acceptSteer, asOwner, run, workspaceId };
};

test("a parked generation commits consumed steer and carries pending steer and local calls forward", async () => {
	const chatId = "chat-steer-park";
	const { acceptSteer, asOwner, run, workspaceId } = await createWebRun(
		chatId,
		{ id: "capability-local", label: "Fixture" },
	);
	const consumed = await acceptSteer("msg-steer-consumed", "Shorter please");
	const pending = await acceptSteer("msg-steer-pending", "Also cite it");
	const localToolPart = {
		type: "tool-read_local_file",
		toolCallId: "call-local-1",
		state: "input-available",
		input: { path: "first-turn.txt" },
	};

	await asOwner.mutation(api.chats.continueActiveWebStreamGeneration, {
		workspaceId,
		chatId,
		runId: run._id,
		assistantMessageId: run.assistantMessageId,
		nextAssistantMessageId: "stream-stream-1-1",
		orderedMessageIds: [
			run.assistantMessageId,
			consumed.messageId,
			"stream-stream-1-1",
		],
		steerAcceptances: [consumed],
		completedAssistantMessages: [
			{
				id: run.assistantMessageId,
				role: "assistant",
				partsJson: JSON.stringify([{ type: "text", text: "Reading." }]),
				text: "Reading.",
				createdAt: Date.now(),
			},
		],
		activeAssistantMessage: {
			id: "stream-stream-1-1",
			role: "assistant",
			partsJson: JSON.stringify([localToolPart]),
			text: "",
			createdAt: Date.now(),
		},
	});

	expect(
		await asOwner.query(api.assistantRuns.listPendingSteerInputs, {
			runId: run._id,
			assistantMessageId: "stream-stream-1-1",
		}),
	).toEqual([
		{
			message: expect.objectContaining({ messageId: pending.messageId }),
			acceptance: pending,
		},
	]);
	const attachableRun = await asOwner.query(
		api.assistantRuns.getAttachableRun,
		{ workspaceId, chatId },
	);
	expect(attachableRun).toMatchObject({
		assistantMessageId: "stream-stream-1-1",
		status: "running",
		pendingLocalCapabilityToolCalls: [
			expect.objectContaining({
				toolCallId: "call-local-1",
				toolName: "read_local_file",
			}),
		],
	});
});

test("an interrupted generation must account for every accepted steer", async () => {
	const chatId = "chat-steer-stop";
	const { acceptSteer, asOwner, run, workspaceId } = await createWebRun(
		chatId,
		null,
	);
	const consumed = await acceptSteer("msg-steer-consumed", "Shorter please");
	await acceptSteer("msg-steer-pending", "Also cite it");
	await asOwner.mutation(api.assistantRuns.requestStopAssistantRun, {
		runId: run._id,
		assistantMessageId: run.assistantMessageId,
	});

	await expect(
		asOwner.mutation(api.assistantRuns.finishStoppedAssistantRun, {
			workspaceId,
			chatId,
			runId: run._id,
			assistantMessageId: run.assistantMessageId,
			steeredGenerationBoundary: {
				orderedMessageIds: [run.assistantMessageId, consumed.messageId],
				steerAcceptances: [consumed],
				assistantMessages: [
					{
						id: run.assistantMessageId,
						role: "assistant",
						partsJson: JSON.stringify([{ type: "text", text: "Partial." }]),
						text: "Partial.",
						createdAt: Date.now(),
					},
				],
			},
		}),
	).rejects.toThrow("Interrupted assistant generation acceptance is stale.");
});

test("a resolved web decision keeps its assistant message and pending steer", async () => {
	const chatId = "chat-steer-decision";
	const { acceptSteer, asOwner, run, workspaceId } = await createWebRun(
		chatId,
		null,
	);
	const pending = await acceptSteer("msg-steer-pending", "Use the newer one");
	const toolCallId = `${run.assistantMessageId}-question`;
	const questions = [
		{
			id: "scope",
			question: "Which source should I use?",
			options: [
				{ label: "Current", description: "Use the current scope." },
				{ label: "All", description: "Use every available scope." },
			],
		},
	];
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
					toolCallId,
					state: "input-available",
					input: { questions },
				},
			]),
			text: "",
			createdAt: 2_002,
		},
	});
	await asOwner.mutation(api.assistantRuns.waitForUserDecision, {
		runId: run._id,
		assistantMessageId: run.assistantMessageId,
		pendingDecision: {
			type: "user_question",
			assistantMessageId: run.assistantMessageId,
			toolCallId,
			questions,
		},
	});
	const answer = (nextAssistantMessageId: string) =>
		asOwner.mutation(api.assistantRunQuestionAnswers.answer, {
			workspaceId,
			chatId,
			runId: run._id,
			nextAssistantMessageId,
			answer: "Current",
		});

	await expect(answer("stream-2")).rejects.toThrow(
		"Assistant message id must stay the same when resuming a web message.",
	);
	await answer(run.assistantMessageId);

	expect(
		await asOwner.query(api.assistantRuns.listPendingSteerInputs, {
			runId: run._id,
			assistantMessageId: run.assistantMessageId,
		}),
	).toEqual([
		{
			message: expect.objectContaining({ messageId: pending.messageId }),
			acceptance: pending,
		},
	]);
});
