import type { UIMessage } from "ai";
import { describe, expect, it, vi } from "vitest";
import { createHostedActiveChatStreamSession } from "../src/hosted-chat-active-stream.mjs";
import { createHostedChatRunResponseStream } from "../src/hosted-chat-stream-lifecycle.mjs";

const steer = (id: string): UIMessage => ({
	id,
	role: "user",
	parts: [{ type: "text", text: id }],
});
const acceptance = (id: string) => ({
	messageId: id,
	queuedMessageId: `queue-${id}`,
	claimVersion: 1,
});
const pendingTool: UIMessage["parts"][number] = {
	type: "tool-list_local_directory",
	toolCallId: "call-local",
	state: "input-available",
	input: { rootIndex: 0, relativePath: "." },
};

const createSession = () => {
	const transition = vi.fn(async () => null);
	const session = createHostedActiveChatStreamSession({
		controllers: new Map(),
		workspaceId: "workspace",
		chatId: "chat",
		runId: "run",
		messageId: "assistant",
		callbacks: {
			startActiveStream: async () => null,
			updateActiveStream: async () => null,
			startActiveStreamToolCall: async () => null,
			finishActiveStreamToolCall: async () => null,
			transitionActiveStreamGeneration: transition,
		},
	});
	return { session, transition };
};

describe("steering across parked hosted generations", () => {
	it.each([
		"local",
		"approval",
	])("commits consumed steering but leaves a pending steer durable at a %s pause", async (kind) => {
		const { session, transition } = createSession();
		session.acceptSteeredUserMessage(steer("consumed"), acceptance("consumed"));
		session.takePendingSteeredUserMessages(1);
		session.acceptSteeredUserMessage(steer("pending"), acceptance("pending"));
		const finalized = vi.fn();
		const result = await createHostedChatRunResponseStream({
			activeStreamSession: session,
			agent: {},
			assistantMessageId: "assistant",
			assistantRunId: "run",
			chatMessages: [steer("initial")],
			createUiStream: async ({ onEnd }) => {
				onEnd({
					isAborted: false,
					responseMessage: {
						id: "assistant",
						role: "assistant",
						parts: [
							{ type: "step-start" },
							{ type: "text", text: "Before" },
							{ type: "step-start" },
							kind === "local"
								? pendingTool
								: {
										type: "tool-delete_note",
										toolCallId: "approval-call",
										state: "approval-requested",
										input: { noteId: "note" },
										approval: { id: "approval" },
									},
						],
					},
				});
				return new ReadableStream({
					start(controller) {
						controller.close();
					},
				});
			},
			failAssistantRun: vi.fn(),
			finalizeAssistantRun: finalized,
			finalizedToolSet: { hasTools: true },
			instructions: "",
			logLatency: () => undefined,
			streamLatencyTracker: {
				getFinishDetails: () => ({}),
				wrapStream: (stream) => stream,
			},
		});
		if (!result.ok) throw result.error;
		for await (const _ of result.responseStream) {
			/* drain */
		}
		expect(transition).toHaveBeenCalledExactlyOnceWith(
			expect.objectContaining({
				orderedMessageIds: ["assistant", "consumed", "stream-assistant-1"],
				steerAcceptances: [acceptance("consumed")],
				activeAssistantMessage: expect.objectContaining({
					id: "stream-assistant-1",
				}),
			}),
		);
		expect(finalized).toHaveBeenCalledWith(
			expect.objectContaining({
				responseMessage: expect.objectContaining({ id: "stream-assistant-1" }),
			}),
		);
		session.cleanup();
	});

	it("places continuation step-zero steering after every prior tool step", async () => {
		const { session, transition } = createSession();
		const priorParts: UIMessage["parts"] = [
			{ type: "step-start" },
			{ type: "text", text: "Earlier work" },
			{ type: "step-start" },
			{
				...pendingTool,
				state: "output-error",
				errorText: "Local permission denied",
			},
		];
		session.acceptSteeredUserMessage(steer("restored"), acceptance("restored"));
		const result = await createHostedChatRunResponseStream({
			activeStreamSession: session,
			agent: {},
			assistantMessageId: "assistant",
			assistantRunId: "run",
			chatMessages: [
				steer("initial"),
				{ id: "assistant", role: "assistant", parts: priorParts },
			],
			createUiStream: async ({ onEnd }) => {
				expect(session.takePendingSteeredUserMessages(0)).toEqual([
					steer("restored"),
				]);
				onEnd({
					isAborted: false,
					responseMessage: {
						id: "assistant",
						role: "assistant",
						parts: [
							...priorParts,
							{ type: "step-start" },
							{ type: "text", text: "New plan" },
						],
					},
				});
				return new ReadableStream({
					start(controller) {
						controller.close();
					},
				});
			},
			failAssistantRun: vi.fn(),
			finalizeAssistantRun: vi.fn(),
			finalizedToolSet: { hasTools: true },
			instructions: "",
			logLatency: () => undefined,
			streamLatencyTracker: {
				getFinishDetails: () => ({}),
				wrapStream: (stream) => stream,
			},
		});
		if (!result.ok) throw result.error;
		for await (const _ of result.responseStream) {
			/* drain */
		}
		expect(transition).toHaveBeenCalledExactlyOnceWith(
			expect.objectContaining({
				orderedMessageIds: ["assistant", "restored", "stream-assistant-1"],
				completedAssistantMessages: [
					expect.objectContaining({ id: "assistant", parts: priorParts }),
				],
				activeAssistantMessage: expect.objectContaining({
					parts: [{ type: "step-start" }, { type: "text", text: "New plan" }],
				}),
			}),
		);
		session.cleanup();
	});
});
