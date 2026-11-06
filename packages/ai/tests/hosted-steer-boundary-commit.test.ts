import type { UIMessage } from "ai";
import { describe, expect, it, vi } from "vitest";
import { createHostedActiveChatStreamSession } from "../src/hosted-chat-active-stream.mjs";
import {
	createHostedChatRunResponseStream,
	selectHostedSteerBoundaryCommit,
} from "../src/hosted-chat-stream-lifecycle.mjs";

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
const boundary = {
	consumed: [{ input: [steer("consumed")], stepNumber: 1 }],
	pending: [steer("pending")],
	steerAcceptances: [acceptance("consumed"), acceptance("pending")],
};

describe("steer boundary commit policy", () => {
	it("commits all steer and continues pending input when a generation completes", () => {
		expect(
			selectHostedSteerBoundaryCommit({ boundary, status: "completed" }),
		).toEqual({
			commits: true,
			consumed: boundary.consumed,
			pending: boundary.pending,
			startsReplacement: true,
			steerAcceptances: boundary.steerAcceptances,
		});
	});

	it.each([
		"waiting_for_local_tools",
		"waiting_for_user",
	] as const)("commits only consumed steer at a %s pause", (status) => {
		expect(selectHostedSteerBoundaryCommit({ boundary, status })).toEqual({
			commits: true,
			consumed: boundary.consumed,
			pending: [],
			startsReplacement: false,
			steerAcceptances: [acceptance("consumed")],
		});
	});

	it("leaves a pause with only pending steer uncommitted", () => {
		expect(
			selectHostedSteerBoundaryCommit({
				boundary: { ...boundary, consumed: [] },
				status: "waiting_for_local_tools",
			}),
		).toMatchObject({
			commits: false,
			pending: [],
			startsReplacement: false,
			steerAcceptances: [],
		});
	});
});

describe("steer step positions", () => {
	it("counts prior steps only for the assistant message the generation continues", async () => {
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
		session.acceptSteeredUserMessage(steer("restored"), acceptance("restored"));
		const earlierReply: UIMessage = {
			id: "earlier-assistant",
			role: "assistant",
			parts: [
				{ type: "step-start" },
				{ type: "text", text: "Earlier" },
				{ type: "step-start" },
				{ type: "text", text: "Reply" },
			],
		};
		const result = await createHostedChatRunResponseStream({
			activeStreamSession: session,
			agent: {},
			assistantMessageId: "assistant",
			assistantRunId: "run",
			chatMessages: [steer("initial"), earlierReply],
			createUiStream: async ({ onEnd }) => {
				session.takePendingSteeredUserMessages(0);
				onEnd({
					isAborted: false,
					responseMessage: {
						id: "assistant",
						role: "assistant",
						parts: [{ type: "step-start" }, { type: "text", text: "Fresh" }],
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
				orderedMessageIds: ["restored", "stream-assistant-0"],
			}),
		);
		session.cleanup();
	});
});
