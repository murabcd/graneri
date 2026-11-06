import { createServer } from "node:http";
import { CHAT_MODE } from "@workspace/ai/chat-mode";
import { DEFAULT_CHAT_SETTINGS } from "@workspace/ai/chat-settings";
import {
	hostedChatAssistantRunIdHeader,
	hostedChatReplayAcceptedHeader,
	hostedChatReplayQueuedMessageIdHeader,
	hostedChatSteerAcceptedHeader,
	hostedChatSteerQueuedMessageIdHeader,
	hostedChatSteerTurnIdHeader,
} from "@workspace/ai/hosted-chat-response-headers";
import {
	type FunctionReference,
	getFunctionName,
	type OptionalRestArgs,
} from "convex/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { defaultChatModel } from "@/lib/ai/models";
import {
	handleChatRequest,
	handleChatStopRequest,
} from "../server/chat-handler";
import type { JsonObject } from "../server/http-utils";

const convexMock = vi.hoisted(() => ({
	authorizeChatTurn: vi.fn(),
	contextState: vi.fn(),
	mutation: vi.fn(),
	query: vi.fn(),
}));

vi.mock("convex/browser", () => ({
	ConvexHttpClient: class {
		mutation = <Mutation extends FunctionReference<"mutation">>(
			functionReference: Mutation,
			...args: OptionalRestArgs<Mutation>
		) =>
			getFunctionName(functionReference) === "aiAccess:authorizeChatTurn"
				? convexMock.authorizeChatTurn(functionReference, args[0])
				: convexMock.mutation(functionReference, args[0]);
		query = <Query extends FunctionReference<"query">>(
			functionReference: Query,
			...args: OptionalRestArgs<Query>
		) =>
			getFunctionName(functionReference) ===
			"chatContextCompactions:getPreparationState"
				? convexMock.contextState(functionReference, args[0])
				: convexMock.query(functionReference, args[0]);
	},
}));

const previousConvexUrl = process.env.CONVEX_URL;
const previousOpenAiApiKey = process.env.OPENAI_API_KEY;
const defaultChatModelId = defaultChatModel.model;
const getMutationCalls = (functionName: string) =>
	convexMock.mutation.mock.calls.filter(
		([functionReference]) =>
			getFunctionName(functionReference) === functionName,
	);
const mockPreparedTurnQueriesWithNoAcceptance = () => {
	convexMock.query.mockImplementation((functionReference) => {
		const functionName = getFunctionName(functionReference);
		if (
			functionName === "chats:getMessagesSnapshot" ||
			functionName === "assistantRunEvents:listRunEventsAfter" ||
			functionName === "notes:getChatContext"
		) {
			return Promise.resolve([]);
		}
		if (
			functionName === "assistantQueuedMessageAcceptances:getAcceptanceStatus"
		) {
			return Promise.resolve({ status: "not_accepted" });
		}
		return Promise.resolve(null);
	});
};

beforeEach(() => {
	process.env.CONVEX_URL = "https://example.convex.cloud";
	process.env.OPENAI_API_KEY = "test-key";
	convexMock.authorizeChatTurn.mockReset();
	convexMock.authorizeChatTurn.mockResolvedValue({
		admissionReservationId: "admission_1",
		tokenIdentifier: "https://graneri.test|owner",
	});
	convexMock.contextState.mockReset();
	convexMock.contextState.mockResolvedValue({
		compaction: null,
		hasMoreMessages: false,
		messages: [],
	});
	convexMock.query.mockReset();
	convexMock.mutation.mockReset();
});

afterEach(() => {
	if (previousConvexUrl === undefined) {
		delete process.env.CONVEX_URL;
	} else {
		process.env.CONVEX_URL = previousConvexUrl;
	}

	if (previousOpenAiApiKey === undefined) {
		delete process.env.OPENAI_API_KEY;
	} else {
		process.env.OPENAI_API_KEY = previousOpenAiApiKey;
	}
});

const postChatRequest = async (
	body: JsonObject,
	options: { includeHeaders?: boolean; isSteerRoute?: boolean } = {},
) => {
	const server = createServer((request, response) => {
		void handleChatRequest(request, response, {
			isSteerRoute: options.isSteerRoute,
		}).catch((error: unknown) => {
			response.statusCode = 500;
			response.setHeader("Content-Type", "application/json");
			response.end(
				JSON.stringify({
					error: error instanceof Error ? error.message : String(error),
				}),
			);
		});
	});

	await new Promise<void>((resolve) => {
		server.listen(0, "127.0.0.1", resolve);
	});

	try {
		const address = server.address();
		if (!address || typeof address === "string") {
			throw new Error("Expected local HTTP server address.");
		}

		const response = await fetch(`http://127.0.0.1:${address.port}/api/chat`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({
				...DEFAULT_CHAT_SETTINGS,
				projectId: null,
				...body,
			}),
		});

		const responseText = await response.text();
		const result = {
			status: response.status,
			body: responseText
				? (JSON.parse(responseText) as { error?: string })
				: null,
		};
		if (!options.includeHeaders) {
			return result;
		}

		return {
			...result,
			headers: response.headers,
		};
	} finally {
		await new Promise<void>((resolve, reject) => {
			server.close((error) => {
				if (error) {
					reject(error);
					return;
				}

				resolve();
			});
		});
	}
};

const postChatStopRequest = async (body: JsonObject) => {
	const server = createServer((request, response) => {
		void handleChatStopRequest(request, response).catch((error: unknown) => {
			response.statusCode = 500;
			response.setHeader("Content-Type", "application/json");
			response.end(
				JSON.stringify({
					error: error instanceof Error ? error.message : String(error),
				}),
			);
		});
	});

	await new Promise<void>((resolve) => {
		server.listen(0, "127.0.0.1", resolve);
	});

	try {
		const address = server.address();
		if (!address || typeof address === "string") {
			throw new Error("Expected local HTTP server address.");
		}

		const response = await fetch(
			`http://127.0.0.1:${address.port}/api/chat/stop`,
			{
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify(body),
			},
		);

		return {
			status: response.status,
			body: (await response.json()) as { error?: string; ok?: boolean },
		};
	} finally {
		await new Promise<void>((resolve, reject) => {
			server.close((error) => {
				if (error) {
					reject(error);
					return;
				}

				resolve();
			});
		});
	}
};

describe("chat handler persistence failures", () => {
	it("rejects every present invalid local capability value", async () => {
		await expect(
			postChatRequest({
				id: "chat_1",
				workspaceId: "workspace_1",
				convexToken: "token_1",
				model: defaultChatModelId,
				appsEnabled: false,
				localCapabilitySession: "",
				message: {
					id: "message_1",
					role: "user",
					parts: [{ type: "text", text: "hello" }],
				},
			}),
		).resolves.toEqual({
			status: 400,
			body: {
				error: "Local capability session is invalid.",
				errorCode: "local_capability_session_invalid",
			},
		});
		expect(convexMock.query).not.toHaveBeenCalled();
		expect(convexMock.mutation).not.toHaveBeenCalled();
	});

	it("returns structured queue errors when attachable run lookup fails closed", async () => {
		convexMock.query.mockResolvedValueOnce({
			model: defaultChatModelId,
			title: "Existing chat",
		});
		convexMock.query.mockRejectedValueOnce({
			data: {
				code: "ASSISTANT_RUN_INVARIANT_VIOLATION",
				message: "Chat has multiple active assistant runs.",
			},
		});

		await expect(
			postChatRequest(
				{
					id: "chat_1",
					workspaceId: "workspace_1",
					convexToken: "token_1",
					model: defaultChatModelId,
					appsEnabled: false,
					continueRunId: "run_1",
					steerQueuedMessageId: "queued_1",
				},
				{ isSteerRoute: true },
			),
		).resolves.toEqual({
			status: 409,
			body: {
				error: "Chat has multiple active assistant runs.",
				errorCode: "ASSISTANT_RUN_INVARIANT_VIOLATION",
			},
		});
	});

	it("rate limits a model-producing turn before queue or stream mutations", async () => {
		convexMock.query.mockResolvedValueOnce({
			model: defaultChatModelId,
			title: "Existing chat",
		});
		convexMock.query.mockResolvedValueOnce(null);
		convexMock.authorizeChatTurn.mockRejectedValueOnce({
			data: {
				code: "AI_RATE_LIMITED",
				retryAfterMs: 2_500,
			},
		});

		const result = await postChatRequest(
			{
				id: "chat_1",
				workspaceId: "workspace_1",
				convexToken: "token_1",
				model: defaultChatModelId,
				appsEnabled: false,
				message: {
					id: "message_1",
					role: "user",
					parts: [{ type: "text", text: "hello" }],
				},
			},
			{ includeHeaders: true },
		);

		expect(result.status).toBe(429);
		expect(result.body).toEqual({
			error: "Too many chat requests. Please try again shortly.",
			errorCode: "rate_limited",
		});
		expect(result.headers.get("Retry-After")).toBe("3");
		expect(convexMock.mutation).not.toHaveBeenCalled();
	});

	it("returns structured queue errors when replay lookup fails validation", async () => {
		convexMock.query.mockResolvedValueOnce({
			model: defaultChatModelId,
			title: "Existing chat",
		});
		convexMock.query.mockResolvedValueOnce(null);
		convexMock.mutation.mockRejectedValueOnce({
			data: {
				code: "QUEUED_MESSAGE_INVALID_REQUEST_BODY",
				message: "Queued message request body is invalid.",
			},
		});

		await expect(
			postChatRequest({
				id: "chat_1",
				workspaceId: "workspace_1",
				convexToken: "token_1",
				model: defaultChatModelId,
				appsEnabled: false,
				replayQueuedMessageId: "queued_1",
				replayQueuedMessageStatus: "queued",
			}),
		).resolves.toEqual({
			status: 400,
			body: {
				error: "Queued message request body is invalid.",
				errorCode: "QUEUED_MESSAGE_INVALID_REQUEST_BODY",
			},
		});
	});

	it("returns structured lifecycle errors when stop lookup fails closed", async () => {
		convexMock.query.mockRejectedValueOnce({
			data: {
				code: "ASSISTANT_RUN_INVARIANT_VIOLATION",
				message: "Chat has multiple active assistant runs.",
			},
		});

		await expect(
			postChatStopRequest({
				id: "chat_1",
				workspaceId: "workspace_1",
				convexToken: "token_1",
				runId: "run_1",
			}),
		).resolves.toEqual({
			status: 409,
			body: {
				error: "Chat has multiple active assistant runs.",
				errorCode: "ASSISTANT_RUN_INVARIANT_VIOLATION",
			},
		});
		expect(convexMock.authorizeChatTurn).not.toHaveBeenCalled();
	});

	it("rejects empty direct input before loading chat state", async () => {
		await expect(
			postChatRequest({
				id: "chat_1",
				workspaceId: "workspace_1",
				convexToken: "token_1",
				model: defaultChatModelId,
				appsEnabled: false,
				message: {
					id: "message_1",
					role: "user",
					parts: [{ type: "text", text: "   " }],
				},
			}),
		).resolves.toEqual({
			status: 400,
			body: { error: "input must not be empty" },
		});

		expect(convexMock.query).not.toHaveBeenCalled();
		expect(convexMock.mutation).not.toHaveBeenCalled();
	});

	it("fails closed instead of starting an assistant stream", async () => {
		convexMock.query.mockResolvedValueOnce({
			model: defaultChatModelId,
			title: "Existing chat",
		});
		convexMock.query.mockResolvedValueOnce(null);
		convexMock.query.mockResolvedValueOnce([]);
		convexMock.query.mockResolvedValueOnce(null);
		convexMock.mutation.mockRejectedValueOnce(new Error("save failed"));

		await expect(
			postChatRequest({
				id: "chat_1",
				workspaceId: "workspace_1",
				convexToken: "token_1",
				model: defaultChatModelId,
				appsEnabled: false,
				message: {
					id: "message_1",
					role: "user",
					parts: [{ type: "text", text: "hello" }],
				},
			}),
		).resolves.toEqual({
			status: 500,
			body: { error: "Failed to persist user chat message." },
		});

		expect(convexMock.mutation).toHaveBeenCalledTimes(1);
	});

	it.each([
		{
			chatMode: CHAT_MODE.DEFAULT,
			expectedTitleGeneration: false,
			label: "existing titled chat",
			storedChat: {
				model: defaultChatModelId,
				title: "Existing chat",
			},
		},
		{
			chatMode: CHAT_MODE.PLAN,
			expectedTitleGeneration: true,
			label: "new chat without a stored session",
			storedChat: null,
		},
	])("starts a durable background run for an $label without a web stream or web key", async ({
		chatMode,
		expectedTitleGeneration,
		storedChat,
	}) => {
		delete process.env.OPENAI_API_KEY;
		convexMock.query.mockResolvedValueOnce(storedChat);
		convexMock.query.mockResolvedValueOnce(null);
		convexMock.query.mockResolvedValueOnce([]);
		convexMock.query.mockResolvedValueOnce(null);
		convexMock.mutation.mockResolvedValueOnce({ ok: true });
		convexMock.mutation.mockResolvedValueOnce({
			_id: "run_1",
			assistantMessageId: "assistant_1",
			status: "running",
		});

		await expect(
			postChatRequest({
				id: "chat_1",
				workspaceId: "workspace_1",
				convexToken: "token_1",
				model: defaultChatModelId,
				appsEnabled: false,
				chatMode,
				message: {
					id: "message_1",
					role: "user",
					parts: [{ type: "text", text: "hello" }],
				},
			}),
		).resolves.toEqual({
			status: 200,
			body: null,
		});

		expect(convexMock.mutation).toHaveBeenCalledTimes(2);
		expect(convexMock.mutation.mock.calls[1]?.[1]).toMatchObject({
			admissionReservationId: "admission_1",
			chatId: "chat_1",
			job: {
				chatMode,
				model: defaultChatModelId,
				shouldGenerateChatTitle: expectedTitleGeneration,
			},
			workspaceId: "workspace_1",
		});
	});

	it("keeps desktop-local tool turns on the web stream producer", async () => {
		convexMock.query.mockResolvedValueOnce({
			model: defaultChatModelId,
			title: "Existing chat",
		});
		convexMock.query.mockResolvedValueOnce(null);
		convexMock.query.mockResolvedValueOnce([]);
		convexMock.query.mockResolvedValueOnce(null);
		convexMock.mutation.mockResolvedValueOnce({ ok: true });
		convexMock.mutation.mockResolvedValueOnce({
			_id: "run_1",
			assistantMessageId: "assistant_1",
			status: "running",
		});
		convexMock.mutation.mockRejectedValueOnce(
			new Error("active stream failed"),
		);
		convexMock.mutation.mockResolvedValueOnce(null);

		await expect(
			postChatRequest({
				id: "chat_1",
				workspaceId: "workspace_1",
				convexToken: "token_1",
				model: defaultChatModelId,
				appsEnabled: false,
				localCapabilitySession: {
					id: "capability_1",
					label: "Project",
				},
				message: {
					id: "message_1",
					role: "user",
					parts: [{ type: "text", text: "Read the shared project" }],
				},
			}),
		).resolves.toEqual({
			status: 500,
			body: { error: "Failed to start assistant stream." },
		});

		expect(
			convexMock.mutation.mock.calls.map(([reference]) =>
				getFunctionName(reference),
			),
		).toEqual([
			"chats:saveMessage",
			"assistantRuns:startAssistantRun",
			"chats:startActiveStream",
			"assistantRuns:failAssistantRun",
		]);
	});

	it.each([
		{
			name: "adding a capability to a capability-free run",
			requestSession: { id: "capability_1", label: "Project" },
			runSession: null,
		},
		{
			name: "omitting a run-bound capability",
			requestSession: null,
			runSession: { id: "capability_1", label: "Project" },
		},
	])("rejects $name", async ({ requestSession, runSession }) => {
		convexMock.query.mockResolvedValueOnce({
			model: defaultChatModelId,
			title: "Existing chat",
		});
		convexMock.query.mockResolvedValueOnce({
			_id: "run_1",
			assistantMessageId: "assistant_1",
			localCapabilitySession: runSession,
			producer: "web",
			status: "running",
		});

		await expect(
			postChatRequest(
				{
					id: "chat_1",
					workspaceId: "workspace_1",
					convexToken: "token_1",
					model: defaultChatModelId,
					appsEnabled: false,
					continueRunId: "run_1",
					localCapabilitySession: requestSession,
					steerQueuedMessageId: "queued_1",
				},
				{ isSteerRoute: true },
			),
		).resolves.toEqual({
			status: 409,
			body: {
				error: "This run requires its original local capability session.",
				errorCode: "local_capability_session_mismatch",
			},
		});
		expect(convexMock.authorizeChatTurn).not.toHaveBeenCalled();
		expect(convexMock.mutation).not.toHaveBeenCalled();
	});

	it("accepts and persists a completed desktop-local tool continuation", async () => {
		convexMock.query.mockResolvedValueOnce({
			model: defaultChatModelId,
			title: "Existing chat",
		});
		convexMock.query.mockResolvedValueOnce(null);
		convexMock.query.mockResolvedValueOnce([]);
		convexMock.query.mockResolvedValueOnce(null);
		convexMock.contextState.mockResolvedValueOnce({
			compaction: null,
			hasMoreMessages: false,
			messages: [
				{
					id: "user_1",
					role: "user",
					partsJson: JSON.stringify([
						{ type: "text", text: "Read the shared project" },
					]),
					createdAt: 1,
				},
				{
					id: "assistant_1",
					role: "assistant",
					partsJson: JSON.stringify([
						{
							type: "tool-list_local_directory",
							toolCallId: "call_1",
							input: { rootIndex: 0, relativePath: "." },
							state: "input-available",
						},
					]),
					createdAt: 2,
				},
			],
		});
		convexMock.mutation.mockResolvedValueOnce({ ok: true });
		convexMock.mutation.mockResolvedValueOnce({
			_id: "run_2",
			assistantMessageId: "assistant_2",
			status: "running",
		});
		convexMock.mutation.mockRejectedValueOnce(
			new Error("active stream failed"),
		);
		convexMock.mutation.mockResolvedValueOnce(null);

		await expect(
			postChatRequest({
				id: "chat_1",
				workspaceId: "workspace_1",
				convexToken: "token_1",
				model: defaultChatModelId,
				appsEnabled: false,
				localCapabilitySession: {
					id: "capability_1",
					label: "Project",
				},
				trigger: "submit-message",
				messageId: "assistant_1",
				message: {
					id: "assistant_1",
					role: "assistant",
					parts: [
						{
							type: "tool-list_local_directory",
							toolCallId: "call_1",
							input: { rootIndex: 0, relativePath: "." },
							output: {
								entries: [{ name: "meeting.txt", type: "file" }],
								path: ".",
								nextCursor: null,
								visitedEntries: 1,
								excludedEntries: 0,
							},
							state: "output-available",
						},
					],
				},
			}),
		).resolves.toEqual({
			status: 500,
			body: { error: "Failed to start assistant stream." },
		});

		expect(
			convexMock.mutation.mock.calls.map(([reference]) =>
				getFunctionName(reference),
			),
		).toEqual([
			"chats:completeLocalFolderToolMessage",
			"assistantRuns:startAssistantRun",
			"chats:startActiveStream",
			"assistantRuns:failAssistantRun",
		]);
		expect(convexMock.mutation.mock.calls[0]?.[1]).toMatchObject({
			chatId: "chat_1",
			message: {
				id: "assistant_1",
				role: "assistant",
			},
			workspaceId: "workspace_1",
		});
		expect(convexMock.mutation.mock.calls[0]?.[1]).not.toHaveProperty("noteId");
		expect(convexMock.mutation.mock.calls[1]?.[1]).toMatchObject({
			assistantMessageId: "assistant_1",
			chatId: "chat_1",
			workspaceId: "workspace_1",
		});
	});

	it("admits a questionnaire tool output before generic input validation", async () => {
		const questions = [
			{
				id: "sources",
				question: "Which sources may I use?",
				options: [
					{ label: "Notes", description: "Use connected notes." },
					{ label: "Files", description: "Use workspace files." },
					{ label: "Web", description: "Use online sources." },
				],
			},
		];
		const pendingQuestionPart = {
			type: "tool-request_user_input" as const,
			toolCallId: "question_1",
			state: "input-available" as const,
			input: { questions },
		};
		const answer = "> Which sources may I use?\nNotes, Web";

		convexMock.query.mockResolvedValueOnce({
			model: defaultChatModelId,
			title: "Existing chat",
		});
		convexMock.query.mockResolvedValueOnce({
			_id: "run_1",
			assistantMessageId: "assistant_1",
			pendingDecision: {
				type: "user_question",
				assistantMessageId: "assistant_1",
				toolCallId: "question_1",
				questions,
			},
			producer: "convex",
			status: "waiting_for_user",
		});
		convexMock.query.mockResolvedValueOnce([]);
		convexMock.query.mockResolvedValueOnce(null);
		convexMock.contextState.mockResolvedValueOnce({
			compaction: null,
			hasMoreMessages: false,
			messages: [
				{
					id: "user_1",
					role: "user",
					partsJson: JSON.stringify([{ type: "text", text: "Ask me first" }]),
					createdAt: 1,
				},
				{
					id: "assistant_1",
					role: "assistant",
					partsJson: JSON.stringify([pendingQuestionPart]),
					createdAt: 2,
				},
			],
		});
		convexMock.mutation.mockRejectedValueOnce(new Error("answer failed"));

		await expect(
			postChatRequest({
				id: "chat_1",
				workspaceId: "workspace_1",
				convexToken: "token_1",
				model: defaultChatModelId,
				appsEnabled: false,
				continueRunId: "run_1",
				trigger: "submit-message",
				messageId: "assistant_1",
				message: {
					id: "assistant_1",
					role: "assistant",
					parts: [
						{
							...pendingQuestionPart,
							state: "output-available",
							output: { answer },
						},
					],
				},
			}),
		).resolves.toEqual({
			status: 500,
			body: { error: "Failed to persist questionnaire answer." },
		});

		expect(convexMock.mutation).toHaveBeenCalledTimes(1);
		expect(getFunctionName(convexMock.mutation.mock.calls[0]?.[0])).toBe(
			"assistantRunQuestionAnswers:answer",
		);
		expect(convexMock.mutation.mock.calls[0]?.[1]).toMatchObject({
			answer,
			chatId: "chat_1",
			runId: "run_1",
			workspaceId: "workspace_1",
		});
		expect(convexMock.mutation.mock.calls[0]?.[1]).not.toHaveProperty(
			"message",
		);
	});

	it("fails closed when edited branch preservation fails", async () => {
		convexMock.query.mockResolvedValueOnce({
			model: defaultChatModelId,
			title: "Existing chat",
		});
		convexMock.query.mockResolvedValueOnce(null);
		convexMock.query.mockResolvedValueOnce([
			{
				id: "msg-1",
				role: "user",
				partsJson: JSON.stringify([{ type: "text", text: "Original" }]),
				createdAt: 1,
			},
			{
				id: "msg-2",
				role: "assistant",
				partsJson: JSON.stringify([{ type: "text", text: "Old answer" }]),
				createdAt: 2,
			},
		]);
		convexMock.mutation.mockRejectedValueOnce(new Error("branch failed"));

		await expect(
			postChatRequest({
				id: "chat_1",
				workspaceId: "workspace_1",
				convexToken: "token_1",
				model: defaultChatModelId,
				appsEnabled: false,
				trigger: "submit-message",
				messageId: "msg-2",
				message: {
					id: "edited-message",
					role: "user",
					parts: [{ type: "text", text: "Edited question" }],
				},
			}),
		).resolves.toEqual({
			status: 500,
			body: { error: "Failed to prepare edited chat branch." },
		});

		expect(convexMock.mutation).toHaveBeenCalledTimes(1);
		expect(convexMock.mutation.mock.calls[0]?.[1]).toEqual({
			workspaceId: "workspace_1",
			chatId: "chat_1",
			messageId: "msg-2",
		});
		expect(convexMock.query).toHaveBeenCalledTimes(3);
	});

	it("releases the replay claim when atomic acceptance and run start fails", async () => {
		convexMock.query.mockResolvedValueOnce({
			model: defaultChatModelId,
			title: "Existing chat",
		});
		convexMock.query.mockResolvedValueOnce(null);
		convexMock.mutation.mockResolvedValueOnce({
			status: "claimed",
			claimedMessage: {
				_id: "queued_1",
				filesJson: "[]",
				claimVersion: 2,
				messageId: "message_1",
				text: "queued replay",
				metadataJson: undefined,
			},
		});
		mockPreparedTurnQueriesWithNoAcceptance();
		convexMock.mutation.mockRejectedValueOnce(new Error("start failed"));
		convexMock.mutation.mockResolvedValueOnce(null);

		const result = await postChatRequest(
			{
				id: "chat_1",
				workspaceId: "workspace_1",
				convexToken: "token_1",
				model: defaultChatModelId,
				appsEnabled: false,
				replayQueuedMessageId: "queued_1",
				replayQueuedMessageStatus: "queued",
			},
			{ includeHeaders: true },
		);

		expect(result.status).toBe(500);
		expect(result.body).toEqual({
			error: "Failed to persist user chat message.",
		});
		expect(result.headers.get(hostedChatReplayAcceptedHeader)).toBeNull();
		expect(
			result.headers.get(hostedChatReplayQueuedMessageIdHeader),
		).toBeNull();
		expect(result.headers.get(hostedChatAssistantRunIdHeader)).toBeNull();

		expect(getFunctionName(convexMock.mutation.mock.calls[0]?.[0])).toBe(
			"assistantQueuedMessages:claimForReplay",
		);
		expect(convexMock.mutation.mock.calls[0]?.[1]).toEqual({
			workspaceId: "workspace_1",
			chatId: "chat_1",
			expectedStatus: "queued",
			queuedMessageId: "queued_1",
		});
		expect(convexMock.mutation.mock.calls[1]?.[1]).toMatchObject({
			queuedMessageId: "queued_1",
			claimVersion: 2,
			message: {
				id: "message_1",
				role: "user",
				text: "queued replay",
			},
		});
		expect(
			getMutationCalls("assistantQueuedMessages:releaseClaimed"),
		).toHaveLength(1);
		expect(
			getMutationCalls("assistantQueuedMessages:releaseClaimed")[0]?.[1],
		).toEqual({
			workspaceId: "workspace_1",
			chatId: "chat_1",
			queuedMessageId: "queued_1",
			claimVersion: 2,
		});
	});

	it("rejects a replay request that also includes a client message body", async () => {
		await expect(
			postChatRequest({
				id: "chat_1",
				workspaceId: "workspace_1",
				convexToken: "token_1",
				model: defaultChatModelId,
				appsEnabled: false,
				replayQueuedMessageId: "queued_1",
				replayQueuedMessageStatus: "queued",
				message: {
					id: "client_message_ignored",
					role: "user",
					parts: [{ type: "text", text: "tampered replay" }],
				},
			}),
		).resolves.toEqual({
			status: 400,
			body: {
				error:
					"Queued message replay and steering must not include a client message body.",
				errorCode: "queued_message_body_conflict",
			},
		});

		expect(convexMock.query).not.toHaveBeenCalled();
		expect(convexMock.mutation).not.toHaveBeenCalled();
	});

	it("releases a claimed steer message when the pre-accept session is unavailable", async () => {
		convexMock.query.mockResolvedValueOnce({
			model: defaultChatModelId,
			title: "Existing chat",
		});
		convexMock.query.mockResolvedValueOnce({
			_id: "run_1",
			status: "running",
			assistantMessageId: "assistant_1",
			producer: "web",
		});
		convexMock.mutation.mockResolvedValueOnce({
			_id: "queued_1",
			filesJson: "[]",
			claimVersion: 2,
			messageId: "message_1",
			text: "queued steer",
			metadataJson: undefined,
		});
		mockPreparedTurnQueriesWithNoAcceptance();
		convexMock.mutation.mockResolvedValueOnce(null);

		await expect(
			postChatRequest(
				{
					id: "chat_1",
					workspaceId: "workspace_1",
					convexToken: "token_1",
					model: defaultChatModelId,
					appsEnabled: false,
					continueRunId: "run_1",
					steerQueuedMessageId: "queued_1",
				},
				{ isSteerRoute: true },
			),
		).resolves.toEqual({
			status: 409,
			body: {
				error:
					"The active assistant stream finished before the steer input could attach.",
			},
		});

		expect(getMutationCalls("assistantRuns:failAssistantRun")).toHaveLength(0);
		expect(
			getMutationCalls("assistantQueuedMessages:releaseClaimed"),
		).toHaveLength(1);
		expect(
			getMutationCalls("assistantQueuedMessages:releaseClaimed")[0]?.[1],
		).toEqual({
			workspaceId: "workspace_1",
			chatId: "chat_1",
			queuedMessageId: "queued_1",
			claimVersion: 2,
		});
	});

	it("releases a claimed steer message when pre-accept preparation fails", async () => {
		convexMock.query.mockResolvedValueOnce({
			model: defaultChatModelId,
			title: "Existing chat",
		});
		convexMock.query.mockResolvedValueOnce({
			_id: "run_1",
			status: "running",
			assistantMessageId: "assistant_1",
		});
		convexMock.mutation.mockResolvedValueOnce({
			_id: "queued_1",
			filesJson: "[]",
			claimVersion: 2,
			messageId: "message_1",
			text: "queued steer",
			metadataJson: undefined,
		});
		convexMock.mutation.mockResolvedValueOnce(null);
		convexMock.query.mockRejectedValueOnce(new Error("snapshot failed"));
		convexMock.mutation.mockResolvedValueOnce(null);

		await expect(
			postChatRequest(
				{
					id: "chat_1",
					workspaceId: "workspace_1",
					convexToken: "token_1",
					model: defaultChatModelId,
					appsEnabled: false,
					continueRunId: "run_1",
					steerQueuedMessageId: "queued_1",
				},
				{ isSteerRoute: true },
			),
		).resolves.toEqual({
			status: 500,
			body: { error: "Failed to prepare steered assistant run." },
		});

		expect(getMutationCalls("assistantRuns:failAssistantRun")).toHaveLength(0);
		expect(
			getMutationCalls("assistantQueuedMessages:releaseClaimed")[0]?.[1],
		).toEqual({
			workspaceId: "workspace_1",
			chatId: "chat_1",
			queuedMessageId: "queued_1",
			claimVersion: 2,
		});
	});

	it("fails closed when the pre-accept claim release fails", async () => {
		convexMock.query.mockResolvedValueOnce({
			model: defaultChatModelId,
			title: "Existing chat",
		});
		convexMock.query.mockResolvedValueOnce({
			_id: "run_1",
			status: "running",
			assistantMessageId: "assistant_1",
		});
		convexMock.mutation
			.mockResolvedValueOnce({
				_id: "queued_1",
				filesJson: "[]",
				claimVersion: 2,
				messageId: "message_1",
				text: "queued steer",
				metadataJson: undefined,
			})
			.mockImplementation((functionReference) =>
				getFunctionName(functionReference) ===
				"assistantQueuedMessages:releaseClaimed"
					? Promise.reject(new Error("release failed"))
					: Promise.resolve(null),
			);
		convexMock.query.mockRejectedValueOnce(new Error("snapshot failed"));

		await expect(
			postChatRequest(
				{
					id: "chat_1",
					workspaceId: "workspace_1",
					convexToken: "token_1",
					model: defaultChatModelId,
					appsEnabled: false,
					continueRunId: "run_1",
					steerQueuedMessageId: "queued_1",
				},
				{ isSteerRoute: true },
			),
		).resolves.toEqual({
			status: 500,
			body: { error: "Failed to release claimed steered message." },
		});

		expect(getMutationCalls("assistantRuns:failAssistantRun")).toHaveLength(0);
		expect(
			getMutationCalls("assistantQueuedMessages:releaseClaimed"),
		).toHaveLength(1);
		expect(
			getMutationCalls("assistantQueuedMessages:releaseClaimed")[0]?.[1],
		).toEqual({
			workspaceId: "workspace_1",
			chatId: "chat_1",
			queuedMessageId: "queued_1",
			claimVersion: 2,
		});
	});

	it("prepares steered input from the claimed queue row without a client message body", async () => {
		convexMock.query.mockResolvedValueOnce({
			model: defaultChatModelId,
			title: "Existing chat",
		});
		convexMock.query.mockResolvedValueOnce({
			_id: "run_1",
			status: "running",
			assistantMessageId: "assistant_1",
		});
		convexMock.mutation.mockResolvedValueOnce({
			_id: "queued_1",
			filesJson: "[]",
			claimVersion: 2,
			messageId: "message_1",
			text: "queued steer",
			metadataJson: undefined,
		});
		convexMock.mutation.mockResolvedValueOnce(null);
		convexMock.query.mockRejectedValueOnce(new Error("snapshot failed"));
		convexMock.mutation.mockResolvedValueOnce(null);

		await expect(
			postChatRequest(
				{
					id: "chat_1",
					workspaceId: "workspace_1",
					convexToken: "token_1",
					model: defaultChatModelId,
					appsEnabled: false,
					continueRunId: "run_1",
					steerQueuedMessageId: "queued_1",
				},
				{ isSteerRoute: true },
			),
		).resolves.toEqual({
			status: 500,
			body: { error: "Failed to prepare steered assistant run." },
		});

		expect(convexMock.mutation.mock.calls[0]?.[1]).toEqual({
			runId: "run_1",
			queuedMessageId: "queued_1",
		});
		expect(
			getMutationCalls("assistantQueuedMessages:releaseClaimed")[0]?.[1],
		).toEqual({
			workspaceId: "workspace_1",
			chatId: "chat_1",
			queuedMessageId: "queued_1",
			claimVersion: 2,
		});
	});

	it("accepts the selected steered input and lets the Convex producer continue it", async () => {
		convexMock.query.mockResolvedValueOnce({
			model: defaultChatModelId,
			title: "Existing chat",
		});
		convexMock.query.mockResolvedValueOnce({
			_id: "run_1",
			status: "running",
			assistantMessageId: "assistant_1",
			producer: "convex",
		});
		convexMock.mutation.mockResolvedValueOnce({
			_id: "queued_1",
			filesJson: "[]",
			claimVersion: 2,
			messageId: "message_1",
			text: "queued steer",
			metadataJson: undefined,
		});
		convexMock.query.mockResolvedValueOnce([]);
		convexMock.query.mockResolvedValueOnce([]);
		convexMock.query.mockResolvedValueOnce(null);
		convexMock.mutation.mockResolvedValueOnce(null);

		const result = await postChatRequest(
			{
				id: "chat_1",
				workspaceId: "workspace_1",
				convexToken: "token_1",
				model: defaultChatModelId,
				appsEnabled: false,
				continueRunId: "run_1",
				steerQueuedMessageId: "queued_1",
			},
			{ includeHeaders: true, isSteerRoute: true },
		);

		expect(result.status).toBe(200);
		expect(result.body).toBeNull();
		expect(result.headers.get(hostedChatSteerAcceptedHeader)).toBe("true");
		expect(result.headers.get(hostedChatSteerQueuedMessageIdHeader)).toBe(
			"queued_1",
		);
		expect(result.headers.get(hostedChatSteerTurnIdHeader)).toBe("run_1");
		expect(result.headers.get(hostedChatAssistantRunIdHeader)).toBe("run_1");
		expect(convexMock.mutation).toHaveBeenCalledTimes(2);
		expect(convexMock.mutation.mock.calls[1]?.[1]).toMatchObject({
			admissionReservationId: "admission_1",
			runId: "run_1",
			queuedMessageId: "queued_1",
			claimVersion: 2,
			message: expect.objectContaining({
				id: "message_1",
				role: "user",
				text: "queued steer",
			}),
		});
	});

	it.each([
		"before_prepare",
		"during_claim",
	])("keeps late steering queued when the run ends %s", async (boundary) => {
		convexMock.query.mockResolvedValueOnce({
			model: defaultChatModelId,
			title: "Existing chat",
		});
		convexMock.query.mockResolvedValueOnce(
			boundary === "before_prepare"
				? null
				: {
						_id: "run_1",
						status: "running",
						assistantMessageId: "assistant_1",
						producer: "convex",
					},
		);
		if (boundary === "during_claim")
			convexMock.mutation.mockRejectedValueOnce({
				data: {
					code: "ASSISTANT_RUN_NOT_ACTIVE",
					message: "Assistant run is no longer active.",
				},
			});
		await expect(
			postChatRequest(
				{
					id: "chat_1",
					workspaceId: "workspace_1",
					convexToken: "token_1",
					model: defaultChatModelId,
					appsEnabled: false,
					continueRunId: "run_1",
					steerQueuedMessageId: "queued_1",
				},
				{ isSteerRoute: true },
			),
		).resolves.toEqual({ status: 200, body: null });
		expect(
			getMutationCalls(
				"assistantQueuedMessageAcceptances:acceptSteeredUserMessage",
			),
		).toHaveLength(0);
		expect(
			getMutationCalls("assistantQueuedMessages:releaseClaimed"),
		).toHaveLength(0);
	});

	it("keeps a steer that reached an ended run queued, without an error", async () => {
		convexMock.query.mockResolvedValueOnce({
			model: defaultChatModelId,
			title: "Existing chat",
		});
		convexMock.query.mockResolvedValueOnce({
			_id: "run_1",
			status: "running",
			assistantMessageId: "assistant_1",
			producer: "convex",
		});
		convexMock.mutation.mockResolvedValueOnce({
			_id: "queued_1",
			filesJson: "[]",
			claimVersion: 2,
			messageId: "message_1",
			text: "queued steer",
			metadataJson: undefined,
		});
		mockPreparedTurnQueriesWithNoAcceptance();
		convexMock.mutation.mockRejectedValueOnce({
			data: {
				code: "INVALID_ASSISTANT_RUN_TRANSITION",
				message: "Assistant run cannot accept steered user input.",
			},
		});
		convexMock.mutation.mockResolvedValueOnce(null);

		await expect(
			postChatRequest(
				{
					id: "chat_1",
					workspaceId: "workspace_1",
					convexToken: "token_1",
					model: defaultChatModelId,
					appsEnabled: false,
					continueRunId: "run_1",
					steerQueuedMessageId: "queued_1",
				},
				{ isSteerRoute: true },
			),
		).resolves.toEqual({ status: 200, body: null });

		expect(
			getMutationCalls("assistantQueuedMessages:releaseClaimed").at(-1)?.[1],
		).toEqual({
			workspaceId: "workspace_1",
			chatId: "chat_1",
			queuedMessageId: "queued_1",
			claimVersion: 2,
		});
	});

	it("holds an ambiguous steer claim when acceptance status lookup fails", async () => {
		convexMock.query.mockResolvedValueOnce({
			model: defaultChatModelId,
			title: "Existing chat",
		});
		convexMock.query.mockResolvedValueOnce({
			_id: "run_1",
			status: "running",
			assistantMessageId: "assistant_1",
			producer: "convex",
		});
		convexMock.query.mockImplementation((functionReference) => {
			const functionName = getFunctionName(functionReference);
			if (
				functionName === "chats:getMessagesSnapshot" ||
				functionName === "assistantRunEvents:listRunEventsAfter"
			) {
				return Promise.resolve([]);
			}
			if (
				functionName === "assistantQueuedMessageAcceptances:getAcceptanceStatus"
			) {
				return Promise.reject(new Error("acceptance lookup unavailable"));
			}
			return Promise.resolve(null);
		});
		convexMock.mutation
			.mockResolvedValueOnce({
				_id: "queued_1",
				filesJson: "[]",
				claimVersion: 2,
				messageId: "message_1",
				text: "queued steer",
				metadataJson: undefined,
			})
			.mockRejectedValueOnce(new Error("mutation response lost"))
			.mockResolvedValueOnce(null);

		await expect(
			postChatRequest(
				{
					id: "chat_1",
					workspaceId: "workspace_1",
					convexToken: "token_1",
					model: defaultChatModelId,
					appsEnabled: false,
					continueRunId: "run_1",
					steerQueuedMessageId: "queued_1",
				},
				{ isSteerRoute: true },
			),
		).resolves.toEqual({
			status: 500,
			body: { error: "Failed to verify queued message acceptance." },
		});

		expect(getMutationCalls("assistantRuns:failAssistantRun")).toHaveLength(0);
		expect(
			getMutationCalls("assistantQueuedMessages:releaseClaimed"),
		).toHaveLength(0);
	});

	it("does not stop a newer run with a stale run id", async () => {
		convexMock.query.mockResolvedValueOnce({
			_id: "run_2",
			status: "running",
			assistantMessageId: "assistant_2",
		});

		await expect(
			postChatStopRequest({
				id: "chat_1",
				workspaceId: "workspace_1",
				convexToken: "token_1",
				runId: "run_1",
			}),
		).resolves.toEqual({ status: 200, body: { ok: true } });

		expect(convexMock.mutation).not.toHaveBeenCalled();
	});

	it("requires the run to stop", async () => {
		await expect(
			postChatStopRequest({
				id: "chat_1",
				workspaceId: "workspace_1",
				convexToken: "token_1",
			}),
		).resolves.toEqual({
			status: 400,
			body: { error: "id, workspaceId, convexToken, and runId are required." },
		});

		expect(convexMock.query).not.toHaveBeenCalled();
	});

	it("keeps manual stops retryable when durable active stream cleanup fails", async () => {
		convexMock.query.mockResolvedValueOnce({
			_id: "run_1",
			status: "running",
			assistantMessageId: "assistant_1",
		});
		convexMock.mutation.mockResolvedValueOnce(null);
		convexMock.mutation.mockRejectedValueOnce(
			new Error("active stream cleanup failed"),
		);

		await expect(
			postChatStopRequest({
				id: "chat_1",
				workspaceId: "workspace_1",
				convexToken: "token_1",
				runId: "run_1",
			}),
		).resolves.toEqual({
			status: 500,
			body: { error: "active stream cleanup failed" },
		});

		expect(convexMock.mutation).toHaveBeenCalledTimes(2);
		expect(convexMock.mutation.mock.calls[0]?.[1]).toEqual({
			runId: "run_1",
			assistantMessageId: "assistant_1",
			stopReason: "user_requested",
		});
		expect(convexMock.mutation.mock.calls[1]?.[1]).toEqual({
			workspaceId: "workspace_1",
			chatId: "chat_1",
			runId: "run_1",
			assistantMessageId: "assistant_1",
		});
		expect(
			getMutationCalls("assistantRuns:finishStoppedAssistantRun"),
		).toHaveLength(0);
	});
});
