import type { UIMessage } from "ai";
import { describe, expect, it } from "vitest";
import {
	mergeRendererChatSessionMessages,
	prepareRendererHumanDecisionMessages,
	resolveActiveAssistantMessageId,
	resolveLiveAssistantMessageId,
	shouldAutomaticallyContinueRendererChat,
} from "../src/lib/renderer-chat-session";

const message = (
	id: string,
	role: "assistant" | "user",
	text: string,
): UIMessage => ({
	id,
	parts: [{ text, type: "text" }],
	role,
});

describe("renderer chat session", () => {
	it("treats only the active reply with visible streamed text as live", () => {
		const activeRun = { assistantMessageId: "assistant-1" };
		const live = message("assistant-1", "assistant", "Streaming");
		const resolve = (
			overrides: Partial<Parameters<typeof resolveLiveAssistantMessageId>[0]>,
		) =>
			resolveLiveAssistantMessageId({
				activeAssistantMessageId: "assistant-1",
				activeRun,
				controllerMessages: [live],
				isStreaming: true,
				...overrides,
			});

		expect(resolve({})).toBe("assistant-1");
		expect(resolve({ isStreaming: false })).toBeNull();
		expect(resolve({ activeRun: null })).toBeNull();
		// A refused replay leaves no visible live text; keep the saved snapshot.
		expect(
			resolve({
				controllerMessages: [message("assistant-1", "assistant", "")],
			}),
		).toBeNull();
		expect(
			resolve({ activeRun: { assistantMessageId: "assistant-2" } }),
		).toBeNull();
	});

	it("keeps a durable run active while local text exists between requests", () => {
		const assistantMessage = message("assistant-1", "assistant", "Complete");

		const state = resolveActiveAssistantMessageId({
			activeRun: {
				assistantMessageId: "assistant-1",
			},
			controllerMessages: [assistantMessage],
			persistedMessages: [],
		});

		expect(state).toBe("assistant-1");
	});

	it("shows server-drained follow-ups after the local controller generation completes", () => {
		const initialUser = message("user-initial", "user", "Start");
		const initialAssistant = message(
			"assistant-initial",
			"assistant",
			"Initial response",
		);
		const firstQueuedUser = message("queued-a", "user", "A");
		const firstQueuedAssistant = message(
			"assistant-a",
			"assistant",
			"Red-black trees",
		);
		const secondQueuedUser = message("queued-b", "user", "B");
		const secondQueuedAssistant = message("assistant-b", "assistant", "BRAVO");
		const thirdQueuedUser = message("queued-c", "user", "C");
		const thirdQueuedAssistant = message("assistant-c", "assistant", "CHARLIE");
		const controllerMessages = [
			initialUser,
			initialAssistant,
			firstQueuedUser,
			firstQueuedAssistant,
		];
		const persistedFirstQueuedAssistant = message(
			"assistant-a",
			"assistant",
			"Red-black",
		);
		const persistedMessages = [
			initialUser,
			initialAssistant,
			firstQueuedUser,
			persistedFirstQueuedAssistant,
			secondQueuedUser,
			secondQueuedAssistant,
			thirdQueuedUser,
			thirdQueuedAssistant,
		];

		const mergedMessages = mergeRendererChatSessionMessages({
			activeAssistantMessageId: null,
			controllerMessages,
			activeRun: null,
			persistedMessages,
		});

		expect(mergedMessages).toEqual([
			...controllerMessages,
			secondQueuedUser,
			secondQueuedAssistant,
			thirdQueuedUser,
			thirdQueuedAssistant,
		]);
	});

	it("uses the latest assistant after the latest user for active-run identity", () => {
		const state = resolveActiveAssistantMessageId({
			activeRun: {
				assistantMessageId: "run-assistant",
			},
			controllerMessages: [
				message("old-assistant", "assistant", "Old"),
				message("latest-user", "user", "Continue"),
				message("streaming-assistant", "assistant", "Partial"),
			],
			persistedMessages: [],
		});

		expect(state).toBe("streaming-assistant");
	});

	it("orders a steer before its successor reply within the same uninterrupted run", () => {
		const originalUser = {
			...message("user-1", "user", "Start"),
			createdAt: 100,
		};
		const originalReply = {
			...message("assistant-1", "assistant", "First answer"),
			createdAt: 200,
		};
		const steer = {
			...message("queued-user-2", "user", "Change direction"),
			createdAt: 300,
		};
		const nextReply = {
			...message("assistant-2", "assistant", "Second answer"),
			createdAt: 400,
		};
		const nextSteer = {
			...message("queued-user-3", "user", "Another direction"),
			createdAt: 500,
		};
		const merged = mergeRendererChatSessionMessages({
			activeAssistantMessageId: nextReply.id,
			activeRun: { assistantMessageId: nextReply.id, startedAt: 150 },
			controllerMessages: [originalUser, originalReply, steer],
			persistedMessages: [
				originalUser,
				originalReply,
				steer,
				nextSteer,
				nextReply,
			],
		});
		expect(merged.map(({ id }) => id)).toEqual([
			originalUser.id,
			originalReply.id,
			steer.id,
			nextReply.id,
			nextSteer.id,
		]);
	});

	it("places queued persisted input before the replacement assistant after steer", () => {
		const persistedUser = message("queued-user", "user", "Steer");
		const activeAssistant = message(
			"replacement-assistant",
			"assistant",
			"Replacement",
		);

		const mergedMessages = mergeRendererChatSessionMessages({
			activeAssistantMessageId: activeAssistant.id,
			controllerMessages: [persistedUser, activeAssistant],
			activeRun: {
				assistantMessageId: "run-assistant",
				interruptedAssistantMessageIds: ["interrupted-assistant"],
			},
			persistedMessages: [persistedUser],
		});

		expect(mergedMessages.map(({ id }) => id)).toEqual([
			"queued-user",
			"replacement-assistant",
		]);
	});

	it("keeps questionnaire outputs on the explicit continuation path", () => {
		const questionnaireMessage: UIMessage = {
			id: "assistant-question",
			role: "assistant",
			parts: [
				{ type: "step-start" },
				{
					type: "tool-request_user_input",
					toolCallId: "question-1",
					state: "output-available",
					input: {
						questions: [
							{
								id: "sources",
								question: "Which sources may I use?",
								options: [
									{ label: "Notes", description: "Use connected notes." },
									{ label: "Web", description: "Use online sources." },
								],
							},
						],
					},
					output: { answer: "Notes, Web" },
				},
			],
		};

		expect(
			shouldAutomaticallyContinueRendererChat({
				messages: [questionnaireMessage],
			}),
		).toBe(false);
	});

	it("places a persisted questionnaire last before adding its tool output", () => {
		const userMessage = message("user-1", "user", "Ask me first");
		const questionnaireMessage: UIMessage = {
			id: "assistant-question",
			role: "assistant",
			parts: [
				{
					type: "tool-request_user_input",
					toolCallId: "question-1",
					state: "input-available",
					input: {
						questions: [
							{
								id: "sources",
								question: "Which sources may I use?",
								options: [
									{ label: "Notes", description: "Use connected notes." },
									{ label: "Web", description: "Use online sources." },
								],
							},
						],
					},
				},
			],
		};

		const preparedMessages = prepareRendererHumanDecisionMessages({
			decision: {
				type: "user_question",
				assistantMessageId: questionnaireMessage.id,
				toolCallId: "question-1",
			},
			messages: [
				userMessage,
				questionnaireMessage,
				message("later-assistant", "assistant", "Stale local output"),
			],
		});

		expect(preparedMessages).toEqual([userMessage, questionnaireMessage]);
		expect(preparedMessages.at(-1)?.role).toBe("assistant");
	});

	it("prepares the current approval segment instead of a stale accumulated SDK response", () => {
		const approval: UIMessage = {
			id: "current",
			role: "assistant",
			parts: [
				{
					type: "tool-delete_note",
					toolCallId: "approval-call",
					state: "approval-requested",
					input: { noteId: "note" },
					approval: { id: "approval" },
				},
			],
		};
		expect(
			prepareRendererHumanDecisionMessages({
				decision: {
					type: "tool_approval",
					assistantMessageId: "current",
					toolCallId: "approval-call",
				},
				messages: [
					message("earlier", "assistant", "Before steer"),
					approval,
					message("stale", "assistant", "Stale output"),
				],
			}),
		).toEqual([message("earlier", "assistant", "Before steer"), approval]);
	});

	it("prefers a locally resolved questionnaire over its pending durable copy", () => {
		const pendingQuestion: UIMessage = {
			id: "assistant-question",
			role: "assistant",
			parts: [
				{
					type: "tool-request_user_input",
					toolCallId: "question-1",
					state: "input-available",
					input: {
						questions: [
							{
								id: "sources",
								question: "Which sources may I use?",
								options: [
									{ label: "Notes", description: "Use connected notes." },
									{ label: "Web", description: "Use online sources." },
								],
							},
						],
					},
				},
			],
		};
		const resolvedQuestion: UIMessage = {
			...pendingQuestion,
			parts: pendingQuestion.parts.map((part) =>
				part.type === "tool-request_user_input"
					? {
							...part,
							state: "output-available" as const,
							output: { answer: "Notes, Web" },
						}
					: part,
			),
		};

		const mergedMessages = mergeRendererChatSessionMessages({
			activeAssistantMessageId: pendingQuestion.id,
			controllerMessages: [resolvedQuestion],
			activeRun: { assistantMessageId: pendingQuestion.id },
			persistedMessages: [pendingQuestion],
		});

		expect(mergedMessages).toEqual([resolvedQuestion]);
	});

	it("still auto-continues ordinary completed client tools", () => {
		const toolMessage: UIMessage = {
			id: "assistant-tool",
			role: "assistant",
			parts: [
				{ type: "step-start" },
				{
					type: "dynamic-tool",
					toolName: "read_local_file",
					toolCallId: "tool-1",
					state: "output-available",
					input: { path: "notes.md" },
					output: { text: "Notes" },
				},
			],
		};

		expect(
			shouldAutomaticallyContinueRendererChat({ messages: [toolMessage] }),
		).toBe(true);
	});
});
