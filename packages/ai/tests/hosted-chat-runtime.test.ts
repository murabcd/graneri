import { describe, expect, it } from "vitest";
import { CHAT_MODE } from "../src/chat-mode.mjs";
import {
	buildHostedChatRuntimeInstructions,
	getHostedChatConvexRouteError,
	getHostedChatSteerTelemetry,
	parseHostedChatTurnIntent,
	prepareHostedChatBranch,
	toHostedQueuedUserMessage,
	validateHostedChatActiveRunPolicy,
	validateHostedChatRequestInput,
} from "../src/hosted-chat-runtime.mjs";

describe("hosted chat route contract", () => {
	it("builds app-server-style steer telemetry", () => {
		expect(
			getHostedChatSteerTelemetry({
				acceptedTurnId: "run-1",
				errorCode: "stream_start_failed",
				expectedTurnId: "run-1",
				isSteerRoute: true,
				outcome: "error",
				queuedMessageId: "queued-1",
			}),
		).toEqual({
			turn_steer_accepted_turn_id: "run-1",
			turn_steer_expected_turn_id: "run-1",
			turn_steer_num_input_images: 0,
			turn_steer_queued_message_id: "queued-1",
			turn_steer_rejection_reason: null,
			turn_steer_result: "accepted",
		});
		expect(
			getHostedChatSteerTelemetry({
				errorCode: "active_run_mismatch",
				expectedTurnId: "run-1",
				isSteerRoute: true,
				outcome: "error",
				queuedMessageId: "queued-1",
			}),
		).toMatchObject({
			turn_steer_accepted_turn_id: null,
			turn_steer_rejection_reason: "expected_turn_mismatch",
			turn_steer_result: "rejected",
		});
		expect(
			getHostedChatSteerTelemetry({
				errorCode: "QUEUED_MESSAGE_NOT_FOUND",
				isSteerRoute: false,
				outcome: "error",
				queuedMessageId: "queued-1",
			}),
		).toMatchObject({
			turn_steer_rejection_reason: "queued_message_unavailable",
			turn_steer_result: "rejected",
		});
		expect(
			getHostedChatSteerTelemetry({
				errorCode: "input_empty",
				isSteerRoute: false,
				outcome: "error",
				queuedMessageId: null,
			}),
		).toBeNull();
	});

	it("validates the app-server-style steer route contract", () => {
		expect(
			parseHostedChatTurnIntent({
				continueRunId: null,
				isSteerRoute: false,
				replayQueuedMessageId: null,
				steerQueuedMessageId: null,
			}),
		).toEqual({
			ok: true,
			intent: { type: "direct", continueRunId: null },
		});
		expect(
			parseHostedChatTurnIntent({
				continueRunId: null,
				isSteerRoute: false,
				replayQueuedMessageId: "queued-replay-1",
				replayQueuedMessageStatus: "paused",
				steerQueuedMessageId: null,
			}),
		).toEqual({
			ok: true,
			intent: {
				type: "replay",
				continueRunId: null,
				expectedStatus: "paused",
				queuedMessageId: "queued-replay-1",
			},
		});
		expect(
			parseHostedChatTurnIntent({
				continueRunId: "run-1",
				isSteerRoute: true,
				replayQueuedMessageId: null,
				steerQueuedMessageId: "queued-1",
			}),
		).toEqual({
			ok: true,
			intent: {
				type: "steer",
				continueRunId: "run-1",
				queuedMessageId: "queued-1",
			},
		});
		expect(
			parseHostedChatTurnIntent({
				continueRunId: "run-1",
				isSteerRoute: false,
				replayQueuedMessageId: null,
				steerQueuedMessageId: "queued-1",
			}),
		).toMatchObject({
			errorCode: "steer_route_required",
			statusCode: 400,
		});
		expect(
			parseHostedChatTurnIntent({
				continueRunId: null,
				isSteerRoute: true,
				replayQueuedMessageId: null,
				steerQueuedMessageId: "queued-1",
			}),
		).toMatchObject({
			errorCode: "steer_context_missing",
			statusCode: 400,
		});
		expect(
			parseHostedChatTurnIntent({
				continueRunId: "run-1",
				isSteerRoute: true,
				replayQueuedMessageId: "queued-replay-1",
				replayQueuedMessageStatus: "queued",
				steerQueuedMessageId: "queued-steer-1",
			}),
		).toMatchObject({
			errorCode: "queued_message_mode_conflict",
			statusCode: 400,
		});
		expect(
			parseHostedChatTurnIntent({
				continueRunId: "run-1",
				hasMessage: true,
				isSteerRoute: true,
				replayQueuedMessageId: null,
				steerQueuedMessageId: "queued-1",
			}),
		).toMatchObject({
			errorCode: "queued_message_body_conflict",
			statusCode: 400,
		});
		expect(
			parseHostedChatTurnIntent({
				continueRunId: null,
				hasMessage: true,
				isSteerRoute: false,
				replayQueuedMessageId: "queued-replay-1",
				replayQueuedMessageStatus: "queued",
				steerQueuedMessageId: null,
			}),
		).toMatchObject({
			errorCode: "queued_message_body_conflict",
			statusCode: 400,
		});
		expect(
			parseHostedChatTurnIntent({
				continueRunId: "run-1",
				isSteerRoute: false,
				replayQueuedMessageId: "queued-replay-1",
				replayQueuedMessageStatus: "queued",
				steerQueuedMessageId: null,
			}),
		).toMatchObject({
			errorCode: "queued_replay_active_run_conflict",
			statusCode: 400,
		});
		expect(
			parseHostedChatTurnIntent({
				continueRunId: "",
				isSteerRoute: true,
				replayQueuedMessageId: null,
				steerQueuedMessageId: "queued-1",
			}),
		).toMatchObject({
			errorCode: "continue_run_id_invalid",
			statusCode: 400,
		});
		expect(
			parseHostedChatTurnIntent({
				continueRunId: null,
				isSteerRoute: false,
				replayQueuedMessageId: 42,
				steerQueuedMessageId: null,
			}),
		).toMatchObject({
			errorCode: "replay_queued_message_id_invalid",
			statusCode: 400,
		});
		expect(
			parseHostedChatTurnIntent({
				continueRunId: "run-1",
				isSteerRoute: true,
				replayQueuedMessageId: null,
				steerQueuedMessageId: {},
			}),
		).toMatchObject({
			errorCode: "steer_queued_message_id_invalid",
			statusCode: 400,
		});
		expect(
			parseHostedChatTurnIntent({
				continueRunId: null,
				isSteerRoute: false,
				replayQueuedMessageId: "queued-replay-1",
				steerQueuedMessageId: null,
			}),
		).toMatchObject({
			errorCode: "replay_queued_message_status_invalid",
			statusCode: 400,
		});
		expect(
			parseHostedChatTurnIntent({
				continueRunId: null,
				isSteerRoute: false,
				replayQueuedMessageId: "queued-replay-1",
				replayQueuedMessageStatus: "claimed",
				steerQueuedMessageId: null,
			}),
		).toMatchObject({
			errorCode: "replay_queued_message_status_invalid",
			statusCode: 400,
		});
		expect(
			parseHostedChatTurnIntent({
				continueRunId: null,
				isSteerRoute: false,
				replayQueuedMessageId: null,
				replayQueuedMessageStatus: "paused",
				steerQueuedMessageId: null,
			}),
		).toMatchObject({
			errorCode: "replay_queued_message_status_invalid",
			statusCode: 400,
		});
	});

	it("maps missing chat Convex errors to route errors", () => {
		const error = Object.assign(new Error("Chat not found."), {
			data: { code: "CHAT_NOT_FOUND", message: "Chat not found." },
		});

		expect(getHostedChatConvexRouteError(error)).toEqual({
			eventErrorCode: "CHAT_NOT_FOUND",
			payload: {
				error: "Chat not found.",
				errorCode: "CHAT_NOT_FOUND",
			},
			statusCode: 409,
		});
	});

	it("maps stale assistant run transition errors to route conflicts", () => {
		const error = Object.assign(
			new Error(
				'Uncaught ConvexError: {"code":"INVALID_ASSISTANT_RUN_TRANSITION","message":"Assistant run cannot accept steered user input."}',
			),
			{},
		);

		expect(getHostedChatConvexRouteError(error)).toEqual({
			eventErrorCode: "INVALID_ASSISTANT_RUN_TRANSITION",
			payload: {
				error: "Assistant run cannot accept steered user input.",
				errorCode: "INVALID_ASSISTANT_RUN_TRANSITION",
			},
			statusCode: 409,
		});
	});

	it("maps a competing active assistant run to a route conflict", () => {
		const error = Object.assign(new Error("Run already active."), {
			data: {
				code: "ASSISTANT_RUN_ACTIVE",
				message: "Run already active.",
			},
		});

		expect(getHostedChatConvexRouteError(error)).toEqual({
			eventErrorCode: "ASSISTANT_RUN_ACTIVE",
			payload: {
				error: "Chat already has an active assistant run.",
				errorCode: "ASSISTANT_RUN_ACTIVE",
			},
			statusCode: 409,
		});
	});

	it.each([
		"AI_ADMISSION_EXPIRED",
		"AI_ADMISSION_INVALID",
		"AI_ADMISSION_REQUIRED",
	])("maps %s Convex errors to retryable chat conflicts", (code) => {
		const error = Object.assign(new Error("Admission failed."), {
			data: { code, message: "Admission failed." },
		});

		expect(getHostedChatConvexRouteError(error)).toMatchObject({
			eventErrorCode: code,
			statusCode: 409,
		});
	});

	it.each([
		"QUEUED_MESSAGE_ACCEPTANCE_CONFLICT",
		"QUEUED_MESSAGE_NOT_CLAIMED",
		"QUEUED_MESSAGE_NOT_FOUND",
	])("maps %s queued lifecycle errors to route conflicts", (code) => {
		const error = Object.assign(new Error("Queued lifecycle conflict."), {
			data: { code, message: "Queued lifecycle conflict." },
		});

		expect(getHostedChatConvexRouteError(error)).toMatchObject({
			eventErrorCode: code,
			statusCode: 409,
		});
	});

	it.each([
		"QUEUED_MESSAGE_ACCEPTANCE_INVALID",
		"QUEUED_MESSAGE_ACCEPTANCE_SAVE_FAILED",
		"QUEUED_MESSAGE_SAVE_FAILED",
	])("maps %s queue invariant errors to server failures", (code) => {
		const error = Object.assign(new Error("Queue invariant failed."), {
			data: { code, message: "Queue invariant failed." },
		});

		expect(getHostedChatConvexRouteError(error)).toEqual({
			eventErrorCode: code,
			payload: {
				error: "Queue invariant failed.",
				errorCode: code,
			},
			statusCode: 500,
		});
	});

	it.each([
		"CHAT_BRANCH_MESSAGE_TOO_LARGE",
		"CHAT_MESSAGE_TOO_LARGE",
		"CONTEXT_COMPACTION_TOO_LARGE",
		"QUEUED_MESSAGE_TOO_LARGE",
	])("maps %s Convex errors to input size failures", (code) => {
		const error = Object.assign(new Error("Document is too large."), {
			data: { code, message: "Document is too large." },
		});

		expect(getHostedChatConvexRouteError(error)).toEqual({
			eventErrorCode: "input_too_large",
			payload: {
				error: "Document is too large.",
				errorCode: "input_too_large",
			},
			statusCode: 400,
		});
	});

	it("maps missing chat branch targets to route conflicts", () => {
		const error = Object.assign(new Error("Branch target is unavailable."), {
			data: {
				code: "CHAT_BRANCH_TARGET_NOT_FOUND",
				message: "Branch target is unavailable.",
			},
		});

		expect(getHostedChatConvexRouteError(error)).toEqual({
			eventErrorCode: "CHAT_BRANCH_TARGET_NOT_FOUND",
			payload: {
				error: "Chat branch target is no longer available.",
				errorCode: "CHAT_BRANCH_TARGET_NOT_FOUND",
			},
			statusCode: 409,
		});
	});

	it("maps old chat branch targets to route conflicts", () => {
		const error = Object.assign(new Error("Branch is too large."), {
			data: {
				code: "CHAT_BRANCH_TARGET_TOO_OLD",
				message: "Branch is too large.",
			},
		});

		expect(getHostedChatConvexRouteError(error)).toEqual({
			eventErrorCode: "CHAT_BRANCH_TARGET_TOO_OLD",
			payload: {
				error: "Chat branch target is too far back to replace.",
				errorCode: "CHAT_BRANCH_TARGET_TOO_OLD",
			},
			statusCode: 409,
		});
	});

	it.each([
		"CONTEXT_COMPACTION_INVALID",
		"CONTEXT_COMPACTION_STALE",
	])("maps %s Convex errors to context conflicts", (code) => {
		const error = Object.assign(new Error("Context changed."), {
			data: { code, message: "Context changed." },
		});

		expect(getHostedChatConvexRouteError(error)).toEqual({
			eventErrorCode: code,
			payload: {
				error: "Chat context changed while its history was being compacted.",
				errorCode: code,
			},
			statusCode: 409,
		});
	});

	it("maps missing Convex chat API functions to deployment skew route errors", () => {
		for (const missingFunction of [
			"assistantQueuedMessages:claimForReplay",
			"assistantQueuedMessages:claimForSteer",
			"assistantQueuedMessages:enqueueForActiveRun",
			"assistantQueuedMessages:releaseClaimed",
			"assistantRuns:getAttachableRun",
			"assistantRunQuestionAnswers:answer",
		]) {
			expect(
				getHostedChatConvexRouteError(
					new Error(`Could not find public function for '${missingFunction}'.`),
				),
			).toEqual({
				eventErrorCode: "convex_deployment_out_of_sync",
				payload: {
					error: expect.stringContaining(
						`Convex deployment is out of sync with this Graneri checkout. Missing Convex function: ${missingFunction}.`,
					),
					errorCode: "convex_deployment_out_of_sync",
				},
				statusCode: 500,
			});
		}
	});

	it("adds planning guidance only when Plan mode is selected", () => {
		const defaultInstructions = buildHostedChatRuntimeInstructions({
			chatMode: CHAT_MODE.DEFAULT,
		});
		const planInstructions = buildHostedChatRuntimeInstructions({
			chatMode: CHAT_MODE.PLAN,
		});

		expect(defaultInstructions).not.toContain("Plan mode is active.");
		expect(planInstructions).toContain("Plan mode is active.");
		expect(planInstructions).toContain("Use request_user_input");
		expect(planInstructions).toContain(
			"Do not implement or mutate external state until the user explicitly asks",
		);
	});

	it("validates hosted chat request input before route execution", () => {
		expect(
			validateHostedChatRequestInput({
				hasLocalCapabilitySession: false,
				message: null,
				turnIntent: { type: "direct", continueRunId: null },
			}),
		).toMatchObject({
			errorCode: "message_missing",
			payload: {
				error: "message is required.",
			},
			statusCode: 400,
		});
		expect(
			validateHostedChatRequestInput({
				hasLocalCapabilitySession: false,
				message: {
					id: "empty-user",
					role: "user",
					parts: [{ type: "text", text: "   " }],
				},
				turnIntent: { type: "direct", continueRunId: null },
			}),
		).toMatchObject({
			errorCode: "input_empty",
			payload: {
				error: "input must not be empty",
			},
			statusCode: 400,
		});
		expect(
			validateHostedChatRequestInput({
				hasLocalCapabilitySession: false,
				message: null,
				turnIntent: {
					type: "replay",
					expectedStatus: "queued",
					queuedMessageId: "queued-1",
				},
			}),
		).toBeNull();
		expect(
			validateHostedChatRequestInput({
				hasLocalCapabilitySession: false,
				message: {
					id: "assistant-question",
					role: "assistant",
					parts: [
						{
							type: "tool-request_user_input",
							toolCallId: "question-1",
							state: "output-available",
							input: {
								questions: [
									{
										id: "scope",
										question: "Which scope should I use?",
										options: [
											{
												label: "Current note",
												description: "Use only the current note.",
											},
											{
												label: "All notes",
												description: "Use all available notes.",
											},
										],
									},
								],
							},
							output: { answer: "All notes" },
						},
					],
				},
				turnIntent: { type: "direct", continueRunId: "run-1" },
			}),
		).toBeNull();
		expect(
			validateHostedChatRequestInput({
				hasLocalCapabilitySession: false,
				message: {
					id: "assistant-question-without-run",
					role: "assistant",
					parts: [
						{
							type: "tool-request_user_input",
							toolCallId: "question-1",
							state: "output-available",
							input: {
								questions: [
									{
										id: "scope",
										question: "Which scope should I use?",
										options: [
											{
												label: "Current note",
												description: "Use only the current note.",
											},
											{
												label: "All notes",
												description: "Use all available notes.",
											},
										],
									},
								],
							},
							output: { answer: "All notes" },
						},
					],
				},
				turnIntent: { type: "direct", continueRunId: null },
			}),
		).toMatchObject({ errorCode: "input_empty" });
		expect(
			validateHostedChatRequestInput({
				hasLocalCapabilitySession: false,
				message: {
					id: "assistant-local-tool-output",
					role: "assistant",
					parts: [
						{
							type: "tool-list_local_directory",
							toolCallId: "call-1",
							input: { rootIndex: 0, relativePath: "." },
							output: {
								entries: [],
								path: ".",
								nextCursor: null,
								visitedEntries: 0,
								excludedEntries: 0,
							},
							state: "output-available",
						},
					],
				},
				turnIntent: { type: "direct", continueRunId: null },
			}),
		).toMatchObject({ errorCode: "input_empty" });
		expect(
			validateHostedChatRequestInput({
				hasLocalCapabilitySession: true,
				message: {
					id: "assistant-local-tool-output",
					role: "assistant",
					parts: [
						{
							type: "tool-list_local_directory",
							toolCallId: "call-1",
							input: { rootIndex: 0, relativePath: "." },
							output: {
								entries: [],
								path: ".",
								nextCursor: null,
								visitedEntries: 0,
								excludedEntries: 0,
							},
							state: "output-available",
						},
					],
				},
				turnIntent: { type: "direct", continueRunId: null },
			}),
		).toBeNull();
		expect(
			validateHostedChatRequestInput({
				hasLocalCapabilitySession: false,
				message: {
					id: "assistant-approval",
					role: "assistant",
					parts: [
						{
							type: "tool-delete_automation",
							toolCallId: "call-1",
							input: { automationId: "automation-1" },
							approval: { id: "approval-1", approved: true },
							state: "approval-responded",
						},
					],
				},
				turnIntent: { type: "direct", continueRunId: null },
			}),
		).toBeNull();
	});

	it("reconstructs accepted steer messages from durable queued content", () => {
		expect(
			toHostedQueuedUserMessage({
				filesJson: "[]",
				messageId: "queued-message-1",
				metadataJson: JSON.stringify({
					recipe: { name: "Daily", slug: "daily" },
					recipeOnly: false,
				}),
				text: "Use the queued text",
			}),
		).toEqual({
			id: "queued-message-1",
			role: "user",
			metadata: { recipe: { name: "Daily", slug: "daily" }, recipeOnly: false },
			parts: [{ type: "text", text: "Use the queued text" }],
		});
		expect(() =>
			toHostedQueuedUserMessage({
				filesJson: "[]",
				messageId: "queued-message-invalid-metadata",
				metadataJson: JSON.stringify({ client: "untrusted" }),
				text: "Use the queued text",
			}),
		).toThrow("Queued chat message metadata is invalid.");
		expect(() =>
			toHostedQueuedUserMessage({
				filesJson: "[]",
				messageId: "queued-message-empty",
				text: "   ",
			}),
		).toThrow("Queued chat message cannot be empty.");
		const file = {
			filename: "a.txt",
			mediaType: "text/plain",
			providerMetadata: { graneri: { sizeBytes: 1, storageId: "storage-a" } },
			type: "file",
			url: "https://files.test/a",
		};
		expect(
			toHostedQueuedUserMessage({
				filesJson: JSON.stringify([file]),
				messageId: "queued-message-files",
				text: "",
			}).parts,
		).toEqual([file]);
	});

	it("prepares edited hosted chat branches from stored snapshots", () => {
		const branch = prepareHostedChatBranch({
			message: {
				id: "edited-message",
				role: "user",
				parts: [{ type: "text", text: "Edited question" }],
			},
			messageId: "msg-2",
			storedMessages: [
				{
					id: "msg-1",
					role: "user",
					partsJson: JSON.stringify([{ type: "text", text: "Original" }]),
				},
				{
					id: "msg-2",
					role: "assistant",
					partsJson: JSON.stringify([{ type: "text", text: "Old answer" }]),
				},
			],
			trigger: "submit-message",
		});

		expect(branch.editedMessageIndex).toBe(1);
		expect(branch.shouldCreateChatBranch).toBe(true);
		expect(branch.branchMessageId).toBe("msg-2");
		expect(branch.incomingMessages.map((message) => message.id)).toEqual([
			"msg-1",
			"edited-message",
		]);
	});

	it("replaces a projected stored message with the current canonical message", () => {
		const currentMessage = {
			id: "assistant-approval",
			role: "assistant" as const,
			parts: [
				{
					type: "tool-delete_note",
					toolCallId: "call-1",
					state: "approval-responded",
					input: { noteId: "note-1" },
					approval: { id: "approval-1", approved: true },
				},
			],
		};
		const branch = prepareHostedChatBranch({
			message: currentMessage,
			storedMessages: [
				{
					id: "assistant-approval",
					role: "assistant",
					partsJson: JSON.stringify([
						{ type: "text", text: "I need approval." },
					]),
				},
			],
		});

		expect(branch.incomingMessages).toEqual([currentMessage]);
	});

	it("omits every interrupted assistant segment from continued run context", () => {
		const branch = prepareHostedChatBranch({
			interruptedAssistantMessageIds: [
				"assistant-interrupted-1",
				"assistant-interrupted-2",
			],
			message: {
				id: "steer-2",
				role: "user",
				parts: [{ type: "text", text: "Second steer" }],
			},
			storedMessages: [
				{
					id: "prompt-1",
					role: "user",
					partsJson: JSON.stringify([{ type: "text", text: "First prompt" }]),
				},
				{
					id: "assistant-interrupted-1",
					role: "assistant",
					partsJson: JSON.stringify([
						{ type: "text", text: "Partial answer one" },
					]),
				},
				{
					id: "steer-1",
					role: "user",
					partsJson: JSON.stringify([{ type: "text", text: "First steer" }]),
				},
				{
					id: "assistant-interrupted-2",
					role: "assistant",
					partsJson: JSON.stringify([
						{ type: "text", text: "Partial answer two" },
					]),
				},
			],
			trigger: "submit-message",
		});

		expect(branch.incomingMessages.map((message) => message.id)).toEqual([
			"prompt-1",
			"steer-1",
			"steer-2",
		]);
	});

	it("drains active-turn pending input into continued run context once", () => {
		const branch = prepareHostedChatBranch({
			message: {
				id: "steer-2",
				role: "user",
				parts: [{ type: "text", text: "Second steer" }],
			},
			pendingMessages: [
				{
					id: "steer-1",
					role: "user",
					parts: [{ type: "text", text: "First steer" }],
				},
				{
					id: "steer-2",
					role: "user",
					parts: [{ type: "text", text: "Second steer" }],
				},
			],
			storedMessages: [
				{
					id: "prompt-1",
					role: "user",
					partsJson: JSON.stringify([{ type: "text", text: "First prompt" }]),
				},
				{
					id: "steer-1",
					role: "user",
					partsJson: JSON.stringify([{ type: "text", text: "First steer" }]),
				},
			],
			trigger: "submit-message",
		});

		expect(branch.incomingMessages.map((message) => message.id)).toEqual([
			"prompt-1",
			"steer-1",
			"steer-2",
		]);
	});

	it("delegates stale regenerated branches to durable target validation", () => {
		const branch = prepareHostedChatBranch({
			message: {
				id: "retry-message",
				role: "user",
				parts: [{ type: "text", text: "Try again" }],
			},
			messageId: "missing-message",
			storedMessages: [],
			trigger: "regenerate-message",
		});

		expect(branch.editedMessageIndex).toBe(-1);
		expect(branch.shouldCreateChatBranch).toBe(true);
		expect(branch.branchMessageId).toBe("missing-message");
		expect(branch.incomingMessages).toHaveLength(1);
	});

	it("rejects new sends when an active run is still attachable", () => {
		expect(
			validateHostedChatActiveRunPolicy({
				attachableRun: { _id: "run-1" },
				trigger: "submit-message",
			}),
		).toEqual({
			activeRunId: "run-1",
			error: "Chat already has an active assistant run.",
			errorCode: "active_run_exists",
			statusCode: 409,
		});
	});

	it("allows active run continuations and regeneration", () => {
		const attachableRun = { _id: "run-1" };

		expect(
			validateHostedChatActiveRunPolicy({
				attachableRun,
				continueRunId: "run-1",
				trigger: "submit-message",
			}),
		).toBeNull();
		expect(
			validateHostedChatActiveRunPolicy({
				attachableRun,
				trigger: "regenerate-message",
			}),
		).toBeNull();
	});
});
