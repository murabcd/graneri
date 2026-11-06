import { describe, expect, it, vi } from "vitest";
import {
	getHostedAssistantExecutionOutcome,
	startHostedAssistantExecution,
} from "../src/hosted-chat-execution.mjs";

const createTextStream = () =>
	new ReadableStream({
		start(controller) {
			controller.enqueue({ type: "text-start", id: "text-1" });
			controller.enqueue({
				type: "text-delta",
				id: "text-1",
				delta: "Hello",
			});
			controller.enqueue({ type: "text-end", id: "text-1" });
			controller.close();
		},
	});

describe("hosted assistant execution", () => {
	it("keeps prior tool steps in observed continuation snapshots", async () => {
		const prior = {
			id: "assistant",
			role: "assistant" as const,
			parts: [
				{ type: "step-start" as const },
				{
					type: "tool-list_local_directory" as const,
					toolCallId: "local",
					state: "output-error" as const,
					input: { rootIndex: 0, relativePath: "." },
					errorText: "Permission denied",
				},
			],
		};
		const snapshots: unknown[] = [];
		const execution = await startHostedAssistantExecution({
			agent: {},
			assistantMessageId: prior.id,
			messages: [prior],
			createUiStream: async () => createTextStream(),
			delivery: {
				mode: "stream",
				onMessage: (message) => snapshots.push(structuredClone(message)),
			},
		});
		for await (const _ of execution.stream) {
			/* drain */
		}
		await execution.completion;
		expect(snapshots.length).toBeGreaterThan(0);
		for (const snapshot of snapshots)
			expect(snapshot).toMatchObject({
				id: "assistant",
				parts: expect.arrayContaining(prior.parts),
			});
	});
	it("keeps desktop tool calls pending until their output is supplied", () => {
		const responseMessage = {
			id: "assistant-local",
			role: "assistant" as const,
			parts: [
				{
					type: "tool-list_local_directory" as const,
					toolCallId: "local-call",
					input: { rootIndex: 0, relativePath: "." },
					state: "input-available" as const,
				},
			],
		};
		expect(
			getHostedAssistantExecutionOutcome({ isAborted: false, responseMessage }),
		).toEqual({ responseMessage, status: "waiting_for_local_tools" });
		expect(
			getHostedAssistantExecutionOutcome({ isAborted: true, responseMessage }),
		).toEqual({ responseMessage, status: "aborted" });
		const finishedMessage = {
			...responseMessage,
			parts: [
				{
					...responseMessage.parts[0],
					state: "output-error" as const,
					errorText: "File unavailable",
				},
			],
		};
		expect(
			getHostedAssistantExecutionOutcome({
				isAborted: false,
				responseMessage: finishedMessage,
			}),
		).toEqual({ responseMessage: finishedMessage, status: "completed" });
	});

	it("classifies completion, approval, and question outcomes", () => {
		const completedMessage = {
			id: "assistant-1",
			role: "assistant" as const,
			parts: [{ type: "text" as const, text: "Done" }],
		};
		expect(
			getHostedAssistantExecutionOutcome({
				isAborted: false,
				responseMessage: completedMessage,
			}),
		).toEqual({ responseMessage: completedMessage, status: "completed" });

		const approvalMessage = {
			id: "assistant-2",
			role: "assistant" as const,
			parts: [
				{
					type: "tool-delete_note" as const,
					state: "approval-requested" as const,
					toolCallId: "call-1",
					input: { noteId: "note-1" },
					approval: { id: "approval-1" },
				},
			],
		};
		expect(
			getHostedAssistantExecutionOutcome({
				isAborted: false,
				responseMessage: approvalMessage,
			}),
		).toMatchObject({
			status: "waiting_for_user",
			pendingDecision: {
				approvalId: "approval-1",
				assistantMessageId: "assistant-2",
				toolCallId: "call-1",
				toolName: "delete_note",
			},
		});

		const questionMessage = {
			id: "assistant-3",
			role: "assistant" as const,
			parts: [
				{
					type: "tool-request_user_input" as const,
					state: "input-available" as const,
					toolCallId: "call-2",
					input: {
						questions: [
							{
								id: "workspace",
								question: "Which workspace should I use?",
								options: [
									{
										label: "Current",
										description: "Use the current workspace.",
									},
									{ label: "Another", description: "Use another workspace." },
								],
							},
						],
					},
				},
			],
		};
		expect(
			getHostedAssistantExecutionOutcome({
				isAborted: false,
				responseMessage: questionMessage,
			}),
		).toMatchObject({
			status: "waiting_for_user",
			pendingDecision: {
				type: "user_question",
				assistantMessageId: "assistant-3",
				toolCallId: "call-2",
				questions: [
					{
						id: "workspace",
						question: "Which workspace should I use?",
						options: [
							{ label: "Current", description: "Use the current workspace." },
							{ label: "Another", description: "Use another workspace." },
						],
					},
				],
			},
		});
	});

	it("rejects mixed human-blocking decisions in one step", () => {
		expect(() =>
			getHostedAssistantExecutionOutcome({
				isAborted: false,
				responseMessage: {
					id: "assistant-mixed",
					role: "assistant",
					parts: [
						{
							type: "tool-delete_note",
							state: "approval-requested",
							toolCallId: "approval-call",
							input: { noteId: "note-1" },
							approval: { id: "approval-1" },
						},
						{
							type: "tool-request_user_input",
							state: "input-available",
							toolCallId: "question-call",
							input: {
								questions: [
									{
										id: "scope",
										question: "Which scope should I use?",
										options: [
											{
												label: "Current",
												description: "Use the current scope.",
											},
											{
												label: "All",
												description: "Use every available scope.",
											},
										],
									},
								],
							},
						},
					],
				},
			}),
		).toThrow("approval and clarification");
	});

	it("consumes rich message snapshots and returns the final snapshot", async () => {
		const seen: unknown[] = [];
		const result = await startHostedAssistantExecution({
			agent: {} as never,
			assistantMessageId: "assistant-1",
			messages: [],
			createUiStream: async () => createTextStream(),
			delivery: {
				mode: "consume",
				onMessage: (message) => seen.push(message),
			},
		});
		expect(seen).toHaveLength(3);
		expect(result.outcome).toMatchObject({
			status: "completed",
			responseMessage: {
				role: "assistant",
				parts: [{ type: "text", text: "Hello", state: "done" }],
			},
		});
	});

	it("streams and observes the same execution without exposing lifecycle primitives", async () => {
		const seen: unknown[] = [];
		const responseMessage = {
			id: "assistant-1",
			role: "assistant" as const,
			parts: [{ type: "text" as const, text: "Hello" }],
		};
		const result = await startHostedAssistantExecution({
			agent: {} as never,
			assistantMessageId: "assistant-1",
			messages: [],
			createUiStream: async ({ onEnd }) => {
				onEnd({ isAborted: false, responseMessage });
				return createTextStream();
			},
			delivery: {
				mode: "stream",
				onMessage: (message) => seen.push(message),
			},
		});

		const chunks = [];
		for await (const chunk of result.stream) {
			chunks.push(chunk);
		}

		await expect(result.completion).resolves.toEqual({
			status: "completed",
			responseMessage,
		});
		expect(seen).toHaveLength(3);
		expect(chunks).toHaveLength(3);
	});

	it("forwards step completion to durable execution adapters", async () => {
		const onStepEnd = vi.fn();
		const step = { usage: { inputTokens: 4, outputTokens: 2, totalTokens: 6 } };
		await startHostedAssistantExecution({
			agent: {} as never,
			assistantMessageId: "assistant-1",
			messages: [],
			onStepEnd,
			createUiStream: async (options) => {
				await options.onStepEnd?.(step as never);
				return createTextStream();
			},
			delivery: { mode: "consume" },
		});

		expect(onStepEnd).toHaveBeenCalledWith(step);
	});

	it("fails closed when the SDK produces no finish result or message", async () => {
		await expect(
			startHostedAssistantExecution({
				agent: {} as never,
				assistantMessageId: "assistant-1",
				messages: [],
				createUiStream: async () =>
					new ReadableStream({
						start: (controller) => controller.close(),
					}),
				delivery: { mode: "consume" },
			}),
		).rejects.toThrow(
			"Assistant execution completed without a response message.",
		);
	});
});
