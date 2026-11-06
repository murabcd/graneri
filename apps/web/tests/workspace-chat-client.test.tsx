import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { hostedChatAssistantRunIdHeader } from "@workspace/ai/hosted-chat-response-headers";
import type { UIMessageChunk } from "ai";
import { getFunctionName } from "convex/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useWorkspaceChatClient } from "@/hooks/use-workspace-chat-client";
import type * as RuntimeConfig from "@/lib/runtime-config";
import type { Id } from "../../../convex/_generated/dataModel";

const dependencies = vi.hoisted(() => ({
	convex: { query: vi.fn() },
	mutation: vi.fn(),
}));
vi.mock("convex/react", () => ({
	useConvex: () => dependencies.convex,
	useMutation: () => dependencies.mutation,
}));
vi.mock("@/lib/convex-token", () => ({
	getCachedConvexToken: async () => "test-token",
}));
vi.mock("@/lib/runtime-config", async (importOriginal) => ({
	...(await importOriginal<typeof RuntimeConfig>()),
	getLocalFolderToolApiUrl: () =>
		"http://127.0.0.1:42831/api/local-folder-tool",
}));

const originalFetch = globalThis.fetch;
afterEach(() => {
	cleanup();
	globalThis.fetch = originalFetch;
});

describe("workspace client Stop acceptance", () => {
	it.each([
		"pending",
		"received",
	] as const)("stops the exact run through the real SDK and fetch when receipt is %s", async (receipt) => {
		let accept!: (response: Response) => void;
		const response = new Promise<Response>((resolve) => {
			accept = resolve;
		});
		const stopBodies: string[] = [];
		const fetchMock = vi.fn<typeof fetch>(async (url, init) => {
			if (String(url).endsWith("/api/chat/stop")) {
				stopBodies.push(String(init?.body));
				return Response.json({ ok: true });
			}
			return response;
		});
		globalThis.fetch = fetchMock;
		const { result, rerender } = renderHook(() =>
			useWorkspaceChatClient({
				chatId: "chat-1",
				workspaceId: "workspace-1" as Id<"workspaces">,
			}),
		);
		const client = result.current.chat;
		let sending!: Promise<void>;
		act(() => {
			sending = result.current.sendMessage({ text: "Stop this request" });
		});
		await waitFor(() => expect(fetchMock).toHaveBeenCalledOnce());
		rerender();
		expect(result.current.chat).toBe(client);
		let stopping: Promise<void> | undefined;
		if (receipt === "pending") {
			stopping = result.current.stopRequests(null);
			expect(stopBodies).toEqual([]);
		}
		await act(async () => {
			accept(
				new Response("data: [DONE]\n\n", {
					headers: {
						"Content-Type": "text/event-stream",
						[hostedChatAssistantRunIdHeader]: "run-exact",
					},
				}),
			);
			await sending;
		});
		await (stopping ?? result.current.stopRequests(null));
		expect(stopBodies).toHaveLength(1);
		expect(JSON.parse(stopBodies[0] ?? "{}")).toMatchObject({
			id: "chat-1",
			runId: "run-exact",
			workspaceId: "workspace-1",
		});
	});
});

describe("workspace client local tool continuation", () => {
	it("continues a recovered tool before any request has populated client context", async () => {
		dependencies.convex.query.mockResolvedValue({
			_id: "run-1",
			status: "running",
			assistantMessageId: "assistant-1",
			pendingLocalCapabilityToolCalls: [
				{ toolCallId: "local", toolName: "list_local_directory" },
			],
		});
		const bodies: string[] = [];
		globalThis.fetch = vi.fn<typeof fetch>(async (_, init) => {
			bodies.push(String(init?.body));
			return new Response(
				'data: {"type":"start","messageId":"assistant-1"}\n\ndata: {"type":"start-step"}\n\ndata: {"type":"text-start","id":"answer"}\n\ndata: {"type":"text-delta","id":"answer","delta":"Done"}\n\ndata: {"type":"text-end","id":"answer"}\n\ndata: {"type":"finish"}\n\ndata: [DONE]\n\n',
				{
					headers: {
						"Content-Type": "text/event-stream",
						[hostedChatAssistantRunIdHeader]: "run-1",
					},
				},
			);
		});
		const { result } = renderHook(() =>
			useWorkspaceChatClient({
				chatId: "chat-1",
				workspaceId: "workspace-1" as Id<"workspaces">,
			}),
		);
		const savedMessages = [
			{
				id: "assistant-1",
				role: "assistant" as const,
				parts: [
					{ type: "step-start" as const },
					{
						type: "tool-list_local_directory" as const,
						toolCallId: "local",
						state: "input-available" as const,
						input: { rootIndex: 0, relativePath: "." },
					},
				],
			},
			{
				id: "pending-steer",
				role: "user" as const,
				parts: [{ type: "text" as const, text: "Read again" }],
			},
		];
		// The SDK resolves the output against its last message: the pending one.
		result.current.chat.messages = savedMessages.slice(0, -1);
		await act(() =>
			result.current.addToolOutput({
				tool: "list_local_directory",
				toolCallId: "local",
				output: {
					entries: [],
					path: ".",
					nextCursor: null,
					visitedEntries: 0,
					excludedEntries: 0,
				},
				options: {
					body: {
						continueRunId: "run-1",
						localCapabilitySession: { id: "capability", label: "Fixture" },
					},
				},
			}),
		);
		await waitFor(() => expect(bodies).toHaveLength(1));
		expect(JSON.parse(bodies[0])).toMatchObject({ continueRunId: "run-1" });
	});
	it("strips the original steer intent when approval completes its joined stream", async () => {
		let streamController!: ReadableStreamDefaultController<Uint8Array>;
		const encoder = new TextEncoder();
		const bodies: Array<{ url: string; body: string }> = [];
		globalThis.fetch = vi.fn<typeof fetch>(async (url, init) => {
			bodies.push({ url: String(url), body: String(init?.body) });
			if (bodies.length > 1)
				return new Response(
					'data: {"type":"start","messageId":"assistant-1"}\n\ndata: {"type":"start-step"}\n\ndata: {"type":"text-start","id":"answer"}\n\ndata: {"type":"text-delta","id":"answer","delta":"Done"}\n\ndata: {"type":"text-end","id":"answer"}\n\ndata: {"type":"finish"}\n\ndata: [DONE]\n\n',
					{
						headers: {
							"Content-Type": "text/event-stream",
							[hostedChatAssistantRunIdHeader]: "run-1",
						},
					},
				);
			return new Response(
				new ReadableStream<Uint8Array>({
					start(controller) {
						streamController = controller;
						for (const event of [
							{ type: "start", messageId: "assistant-1" },
							{ type: "start-step" },
							{
								type: "tool-input-available",
								toolCallId: "approval",
								toolName: "delete_note",
								input: { noteId: "fixture" },
							},
							{
								type: "tool-approval-request",
								toolCallId: "approval",
								approvalId: "approval-1",
							},
						])
							controller.enqueue(
								encoder.encode(`data: ${JSON.stringify(event)}\n\n`),
							);
					},
				}),
				{
					headers: {
						"Content-Type": "text/event-stream",
						[hostedChatAssistantRunIdHeader]: "run-1",
					},
				},
			);
		});
		const { result } = renderHook(() =>
			useWorkspaceChatClient({
				chatId: "chat-1",
				workspaceId: "workspace-1" as Id<"workspaces">,
			}),
		);
		let sending!: Promise<unknown>;
		act(() => {
			sending = result.current.sendQueuedMessage(
				{
					id: "steer",
					role: "user",
					parts: [{ type: "text", text: "Ask first" }],
				},
				{ body: { continueRunId: "run-1", steerQueuedMessageId: "queue-1" } },
			);
		});
		await waitFor(() =>
			expect(result.current.chat.messages.at(-1)?.parts).toEqual(
				expect.arrayContaining([
					expect.objectContaining({ state: "approval-requested" }),
				]),
			),
		);
		const approving = result.current.chat.addToolApprovalResponse({
			id: "approval-1",
			approved: true,
			options: { body: { continueRunId: "run-1" } },
		});
		await act(async () => {
			streamController.enqueue(
				encoder.encode('data: {"type":"finish"}\n\ndata: [DONE]\n\n'),
			);
			streamController.close();
			await approving;
			await sending;
		});
		expect(bodies).toHaveLength(2);
		expect(bodies[1]?.url).toMatch(/\/api\/chat$/);
		expect(JSON.parse(bodies[1].body)).not.toHaveProperty(
			"steerQueuedMessageId",
		);
	});
	it("does not resubmit a steer whose joined stream ends with a server tool", async () => {
		let requests = 0;
		globalThis.fetch = vi.fn<typeof fetch>(async () => {
			requests += 1;
			if (requests > 1)
				return Response.json({ error: "Duplicate steer" }, { status: 409 });
			const events =
				requests === 1
					? [
							{ type: "start", messageId: "assistant-1" },
							{ type: "start-step" },
							{
								type: "tool-input-available",
								toolCallId: "search",
								toolName: "tool_search",
								input: { query: "files" },
							},
							{
								type: "tool-output-available",
								toolCallId: "search",
								output: { tools: [] },
							},
							{ type: "finish-step" },
							{ type: "finish" },
						]
					: [{ type: "start", messageId: "empty" }];
			return new Response(
				`${events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join("")}data: [DONE]\n\n`,
				{
					headers: {
						"Content-Type": "text/event-stream",
						[hostedChatAssistantRunIdHeader]: "run-1",
					},
				},
			);
		});
		const { result } = renderHook(() =>
			useWorkspaceChatClient({
				chatId: "chat-1",
				workspaceId: "workspace-1" as Id<"workspaces">,
			}),
		);
		await act(() =>
			result.current.sendQueuedMessage(
				{
					id: "steer-1",
					role: "user",
					parts: [{ type: "text", text: "Read again" }],
				},
				{ body: { continueRunId: "run-1", steerQueuedMessageId: "queue-1" } },
			),
		);
		expect(requests).toBe(1);
	});
	it("does not repeat local outputs already persisted when a steer stream ends", async () => {
		dependencies.convex.query.mockResolvedValue({
			_id: "run-1",
			status: "running",
			assistantMessageId: "assistant-1",
			pendingLocalCapabilityToolCalls: [],
		});
		let requests = 0;
		globalThis.fetch = vi.fn<typeof fetch>(async () => {
			requests += 1;
			if (requests > 1)
				return Response.json({ error: "Duplicate steer" }, { status: 409 });
			// A durable renderer projection can land before the joined stream ends.
			result.current.chat.messages = [
				{
					id: "assistant-1",
					role: "assistant",
					parts: [
						{ type: "step-start" },
						{
							type: "tool-list_local_directory",
							toolCallId: "local",
							state: "output-available",
							input: { rootIndex: 0, relativePath: "." },
							output: {
								entries: [],
								path: ".",
								nextCursor: null,
								visitedEntries: 0,
								excludedEntries: 0,
							},
						},
					],
				},
			];
			return new Response("data: [DONE]\n\n", {
				headers: {
					"Content-Type": "text/event-stream",
					[hostedChatAssistantRunIdHeader]: "run-1",
				},
			});
		});
		const { result } = renderHook(() =>
			useWorkspaceChatClient({
				chatId: "chat-1",
				workspaceId: "workspace-1" as Id<"workspaces">,
			}),
		);
		await act(() =>
			result.current.sendQueuedMessage(
				{
					id: "steer-1",
					role: "user",
					parts: [{ type: "text", text: "Read again" }],
				},
				{ body: { continueRunId: "run-1", steerQueuedMessageId: "queue-1" } },
			),
		);
		expect(requests).toBe(1);
	});
	it("executes the pending local call even when the same step already parked for approval", async () => {
		const localCapabilitySession = { id: "capability-1", label: "QA folder" };
		const output = {
			entries: [],
			path: ".",
			nextCursor: null,
			visitedEntries: 0,
			excludedEntries: 0,
		};
		dependencies.convex.query.mockResolvedValue({
			_id: "run-1",
			assistantMessageId: "assistant-1",
			status: "waiting_for_user",
			localCapabilitySession,
			pendingLocalCapabilityToolCalls: [
				{ toolCallId: "local", toolName: "list_local_directory" },
			],
		});
		const localBodies: string[] = [];
		globalThis.fetch = vi.fn<typeof fetch>(async (url, init) => {
			if (String(url).endsWith("/api/local-folder-tool")) {
				localBodies.push(String(init?.body));
				return Response.json({ output });
			}
			const events = [
				{ type: "start", messageId: "assistant-1" },
				{ type: "start-step" },
				{
					type: "tool-input-available",
					toolCallId: "approval",
					toolName: "delete_note",
					input: { noteId: "qa-note" },
				},
				{
					type: "tool-approval-request",
					approvalId: "approval-1",
					toolCallId: "approval",
				},
				{
					type: "tool-input-available",
					toolCallId: "local",
					toolName: "list_local_directory",
					input: { rootIndex: 0, relativePath: "." },
				},
				{ type: "finish" },
			];
			return new Response(
				`${events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join("")}data: [DONE]\n\n`,
				{
					headers: {
						"Content-Type": "text/event-stream",
						[hostedChatAssistantRunIdHeader]: "run-1",
					},
				},
			);
		});
		const { result } = renderHook(() =>
			useWorkspaceChatClient({
				chatId: "chat-1",
				workspaceId: "workspace-1" as Id<"workspaces">,
			}),
		);
		await act(() =>
			result.current.sendMessage(
				{ text: "Inspect my folder and ask before deleting" },
				{ body: { localCapabilitySession } },
			),
		);
		expect(result.current.chat.error).toBeUndefined();
		expect(localBodies).toHaveLength(1);
		expect(JSON.parse(localBodies[0])).toMatchObject({
			sessionId: "capability-1",
			toolCallId: "local",
		});
		expect(result.current.chat.messages.at(-1)?.parts).toEqual(
			expect.arrayContaining([
				expect.objectContaining({
					toolCallId: "local",
					state: "output-available",
					output,
				}),
			]),
		);
	});
	it("continues a local tool call in a chat's first turn from that turn's request", async () => {
		const localCapabilitySession = { id: "capability-1", label: "Screens" };
		const events = [
			{ type: "start", messageId: "assistant-1" },
			{
				type: "tool-input-available",
				toolCallId: "tool-1",
				toolName: "list_local_directory",
				input: { relativePath: ".", rootIndex: 0 },
			},
			{ type: "finish" },
		];
		globalThis.fetch = vi.fn<typeof fetch>(
			async () =>
				new Response(
					`${events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join("")}data: [DONE]\n\n`,
					{
						headers: {
							"Content-Type": "text/event-stream",
							[hostedChatAssistantRunIdHeader]: "run-1",
						},
					},
				),
		);
		dependencies.convex.query.mockResolvedValue(null);
		const { result } = renderHook(() =>
			useWorkspaceChatClient({
				chatId: "chat-1",
				workspaceId: "workspace-1" as Id<"workspaces">,
			}),
		);

		await act(() =>
			result.current.sendMessage(
				{ text: "List my folder" },
				{ body: { localCapabilitySession } },
			),
		);

		// The continuation reaches the run check instead of failing for lack of
		// the first turn's context.
		await waitFor(() =>
			expect(dependencies.convex.query).toHaveBeenCalledWith(
				expect.anything(),
				{ chatId: "chat-1", workspaceId: "workspace-1" },
			),
		);
	});
});

describe("workspace client local tool ownership", () => {
	const localCapabilitySession = { id: "capability-1", label: "QA folder" };
	const output = {
		entries: [],
		path: ".",
		nextCursor: null,
		visitedEntries: 0,
		excludedEntries: 0,
	};
	const pendingCall = {
		inputJson: JSON.stringify({ rootIndex: 0, relativePath: "." }),
		toolCallId: "local",
		toolName: "list_local_directory",
	};
	const run = {
		_id: "run-1",
		status: "running",
		assistantMessageId: "assistant-1",
		localCapabilitySession,
		pendingLocalCapabilityToolCalls: [pendingCall],
	};
	const pendingAssistant = {
		id: "assistant-1",
		role: "assistant" as const,
		partsJson: JSON.stringify([
			{ type: "step-start" },
			{
				type: "tool-list_local_directory",
				toolCallId: "local",
				state: "input-available",
				input: { rootIndex: 0, relativePath: "." },
			},
		]),
	};
	const decodePendingAssistant = () => ({
		id: pendingAssistant.id,
		role: pendingAssistant.role,
		parts: JSON.parse(pendingAssistant.partsJson),
	});
	const streamResponse = (events: UIMessageChunk[]) =>
		new Response(
			`${events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join("")}data: [DONE]\n\n`,
			{
				headers: {
					"Content-Type": "text/event-stream",
					[hostedChatAssistantRunIdHeader]: "run-1",
				},
			},
		);
	const answer: UIMessageChunk[] = [
		{ type: "start", messageId: "assistant-1" },
		{ type: "start-step" },
		{ type: "text-start", id: "answer" },
		{ type: "text-delta", id: "answer", delta: "Done" },
		{ type: "text-end", id: "answer" },
		{ type: "finish" },
	];
	const mockConvex = () =>
		dependencies.convex.query.mockImplementation(async (reference) =>
			getFunctionName(reference) === "chats:getMessagesSnapshot"
				? [pendingAssistant]
				: run,
		);
	const recover = (
		client: ReturnType<typeof useWorkspaceChatClient>,
		onExecutionError = vi.fn(),
	) =>
		client.recoverLocalToolCalls({
			buildRequestBody: async () => ({
				chatMode: "default",
				convexToken: "token",
				localCapabilitySession,
				mentions: [],
				model: "gpt-6-sol",
				projectId: null,
				reasoningEffort: "medium",
				recipeSlug: null,
				selectedSourceIds: [],
				serviceTier: "auto",
				timezone: "UTC",
				webSearchEnabled: false,
				workspaceId: "workspace-1",
			}),
			onExecutionError,
			run,
		});

	it("lets recovery skip a call the live tool handler is resolving", async () => {
		mockConvex();
		let finishLocalCall!: () => void;
		const localCallFinished = new Promise<void>((resolve) => {
			finishLocalCall = resolve;
		});
		const localCalls: string[] = [];
		const continuations: string[] = [];
		globalThis.fetch = vi.fn<typeof fetch>(async (url, init) => {
			if (String(url).endsWith("/api/local-folder-tool")) {
				localCalls.push(String(init?.body));
				await localCallFinished;
				return Response.json({ output });
			}
			const body = String(init?.body);
			if (JSON.parse(body).continueRunId) {
				continuations.push(body);
				return streamResponse(answer);
			}
			return streamResponse([
				{ type: "start", messageId: "assistant-1" },
				{ type: "start-step" },
				{
					type: "tool-input-available",
					toolCallId: "local",
					toolName: "list_local_directory",
					input: { rootIndex: 0, relativePath: "." },
				},
				{ type: "finish" },
			]);
		});
		const { result } = renderHook(() =>
			useWorkspaceChatClient({
				chatId: "chat-1",
				workspaceId: "workspace-1" as Id<"workspaces">,
			}),
		);

		let sending!: Promise<unknown>;
		act(() => {
			sending = result.current.sendMessage(
				{ text: "List my folder" },
				{ body: { localCapabilitySession } },
			);
		});
		await waitFor(() => expect(localCalls).toHaveLength(1));
		await act(() => recover(result.current));
		await act(async () => {
			finishLocalCall();
			await sending;
		});

		await waitFor(() => expect(continuations).toHaveLength(1));
		expect(localCalls).toHaveLength(1);
	});

	it.each([
		"after its output was continued",
		"while its first execution runs",
	] as const)("resolves a replayed tool call once %s", async (timing) => {
		mockConvex();
		const toolCallStream: UIMessageChunk[] = [
			{ type: "start", messageId: "assistant-1" },
			{ type: "start-step" },
			{
				type: "tool-input-available",
				toolCallId: "local",
				toolName: "list_local_directory",
				input: { rootIndex: 0, relativePath: "." },
			},
			{ type: "finish" },
		];
		let finishLocalCall!: () => void;
		const localCallFinished =
			timing === "while its first execution runs"
				? new Promise<void>((resolve) => {
						finishLocalCall = resolve;
					})
				: Promise.resolve();
		let answerContinuation!: () => void;
		const continuationAnswered = new Promise<void>((resolve) => {
			answerContinuation = resolve;
		});
		const localCalls: string[] = [];
		const continuations: string[] = [];
		const replays: string[] = [];
		globalThis.fetch = vi.fn<typeof fetch>(async (url, init) => {
			if (String(url).endsWith("/api/local-folder-tool")) {
				localCalls.push(String(init?.body));
				await localCallFinished;
				return Response.json({ output });
			}
			if (String(url).includes("/stream")) {
				replays.push(String(url));
				return streamResponse(toolCallStream);
			}
			const body = String(init?.body);
			if (JSON.parse(body).continueRunId) {
				continuations.push(body);
				await continuationAnswered;
				return streamResponse(answer);
			}
			return streamResponse(toolCallStream);
		});
		const { result } = renderHook(() =>
			useWorkspaceChatClient({
				chatId: "chat-1",
				workspaceId: "workspace-1" as Id<"workspaces">,
			}),
		);

		// The SDK awaits its automatic continuation inside the send.
		let sending!: Promise<unknown>;
		act(() => {
			sending = result.current.sendMessage(
				{ text: "List my folder" },
				{ body: { localCapabilitySession } },
			);
		});
		await waitFor(() => expect(localCalls).toHaveLength(1));
		if (timing === "after its output was continued")
			await waitFor(() => expect(continuations).toHaveLength(1));
		let resuming!: Promise<void>;
		act(() => {
			resuming = result.current.chat.resumeStream();
		});
		await waitFor(() => expect(replays).toHaveLength(1));
		if (timing === "while its first execution runs")
			act(() => {
				finishLocalCall();
			});
		// Resuming during an active request runs two SDK requests, which the
		// renderer never starts; status ownership is covered below.
		await waitFor(() => expect(continuations).toHaveLength(1));
		await act(async () => {
			answerContinuation();
			await Promise.all([sending, resuming]);
		});

		expect(localCalls).toHaveLength(1);
		expect(continuations).toHaveLength(1);
		const toolPart = result.current.chat.messages
			.flatMap((message) => message.parts)
			.find((part) => "toolCallId" in part && part.toolCallId === "local");
		expect(toolPart).toMatchObject({ state: "output-available", output });
	});

	it("drops a recovered output that a Stop made stale", async () => {
		mockConvex();
		let finishLocalCall!: () => void;
		const localCallFinished = new Promise<void>((resolve) => {
			finishLocalCall = resolve;
		});
		const requests: string[] = [];
		globalThis.fetch = vi.fn<typeof fetch>(async (url) => {
			requests.push(String(url));
			if (String(url).endsWith("/api/local-folder-tool")) {
				await localCallFinished;
				return Response.json({ output });
			}
			return streamResponse(answer);
		});
		const { result } = renderHook(() =>
			useWorkspaceChatClient({
				chatId: "chat-1",
				workspaceId: "workspace-1" as Id<"workspaces">,
			}),
		);

		let recovering!: Promise<void>;
		act(() => {
			recovering = recover(result.current);
		});
		await waitFor(() => expect(requests).toHaveLength(1));
		await act(() => result.current.stopRequests(null));
		await act(async () => {
			finishLocalCall();
			await recovering;
		});

		expect(requests).toEqual(["http://127.0.0.1:42831/api/local-folder-tool"]);
		expect(result.current.chat.messages).toEqual([]);
	});

	it("does not reseed the chat when Stop lands while saved history loads", async () => {
		let releaseSnapshot!: () => void;
		const snapshotReleased = new Promise<void>((resolve) => {
			releaseSnapshot = resolve;
		});
		let snapshotRequested!: () => void;
		const snapshotWasRequested = new Promise<void>((resolve) => {
			snapshotRequested = resolve;
		});
		dependencies.convex.query.mockImplementation(async (reference) => {
			if (getFunctionName(reference) !== "chats:getMessagesSnapshot")
				return run;
			snapshotRequested();
			await snapshotReleased;
			return [pendingAssistant];
		});
		const requests: string[] = [];
		globalThis.fetch = vi.fn<typeof fetch>(async (url) => {
			requests.push(String(url));
			return String(url).endsWith("/api/local-folder-tool")
				? Response.json({ output })
				: streamResponse(answer);
		});
		const { result } = renderHook(() =>
			useWorkspaceChatClient({
				chatId: "chat-1",
				workspaceId: "workspace-1" as Id<"workspaces">,
			}),
		);
		const initial = [
			{
				id: "prompt",
				role: "user" as const,
				parts: [{ type: "text" as const, text: "List my folder" }],
			},
		];
		result.current.chat.messages = initial;

		let recovering!: Promise<void>;
		act(() => {
			recovering = recover(result.current);
		});
		await snapshotWasRequested;
		await act(() => result.current.stopRequests(null));
		await act(async () => {
			releaseSnapshot();
			await recovering;
		});

		expect(result.current.chat.messages).toEqual(initial);
		expect(requests).toEqual(["http://127.0.0.1:42831/api/local-folder-tool"]);
	});

	it("reuses a recovered output when the stream later replays its call", async () => {
		mockConvex();
		const toolCallStream: UIMessageChunk[] = [
			{ type: "start", messageId: "assistant-1" },
			{ type: "start-step" },
			{
				type: "tool-input-available",
				toolCallId: "local",
				toolName: "list_local_directory",
				input: { rootIndex: 0, relativePath: "." },
			},
			{ type: "finish" },
		];
		let answerContinuation!: () => void;
		const continuationAnswered = new Promise<void>((resolve) => {
			answerContinuation = resolve;
		});
		const localCalls: string[] = [];
		const continuations: string[] = [];
		globalThis.fetch = vi.fn<typeof fetch>(async (url, init) => {
			if (String(url).endsWith("/api/local-folder-tool")) {
				localCalls.push(String(init?.body));
				return Response.json({ output });
			}
			if (String(url).includes("/stream"))
				return streamResponse(toolCallStream);
			continuations.push(String(init?.body));
			await continuationAnswered;
			return streamResponse(answer);
		});
		const { result } = renderHook(() =>
			useWorkspaceChatClient({
				chatId: "chat-1",
				workspaceId: "workspace-1" as Id<"workspaces">,
			}),
		);

		// Recovery resolves the call first and hands its output to a continuation.
		let recovering!: Promise<void>;
		act(() => {
			recovering = recover(result.current);
		});
		await waitFor(() => expect(continuations).toHaveLength(1));
		// The reconnected stream then replays the same call.
		let resuming!: Promise<void>;
		act(() => {
			resuming = result.current.chat.resumeStream();
		});
		await act(async () => {
			answerContinuation();
			await Promise.all([recovering, resuming]);
		});

		expect(localCalls).toHaveLength(1);
		expect(continuations).toHaveLength(1);
	});

	it("leaves a rejected continuation failed instead of recovering it again", async () => {
		mockConvex();
		const localCalls: string[] = [];
		const continuations: string[] = [];
		globalThis.fetch = vi.fn<typeof fetch>(async (url, init) => {
			if (String(url).endsWith("/api/local-folder-tool")) {
				localCalls.push(String(init?.body));
				return Response.json({ output });
			}
			continuations.push(String(init?.body));
			return Response.json(
				{ error: "Local folder tool continuation does not match." },
				{ status: 500 },
			);
		});
		const { result } = renderHook(() =>
			useWorkspaceChatClient({
				chatId: "chat-1",
				workspaceId: "workspace-1" as Id<"workspaces">,
			}),
		);

		await act(() => recover(result.current));
		await waitFor(() => expect(result.current.chat.status).toBe("error"));
		// Each failed request re-runs the recovery effect while the run still
		// reports the call as pending.
		await act(() => recover(result.current));
		await act(() => recover(result.current));

		expect(localCalls).toHaveLength(1);
		expect(continuations).toHaveLength(1);
		expect(result.current.chat.status).toBe("error");
	});

	it.each([
		"continues once after it",
		"stays stopped when Stop lands first",
		"stays stopped when Stop lands during its check",
	] as const)("starts no continuation while a reconnect attaches, then %s", async (outcome) => {
		mockConvex();
		const stopsDuringCheck =
			outcome === "stays stopped when Stop lands during its check";
		let finishCheck!: () => void;
		const checkFinished = new Promise<void>((resolve) => {
			finishCheck = resolve;
		});
		if (stopsDuringCheck)
			dependencies.convex.query.mockImplementationOnce(async () => {
				await checkFinished;
				return run;
			});
		let attach!: () => void;
		const attached = new Promise<void>((resolve) => {
			attach = resolve;
		});
		const continuations: string[] = [];
		globalThis.fetch = vi.fn<typeof fetch>(async (url, init) => {
			if (String(url).includes("/stream")) {
				await attached;
				return new Response(null, { status: 204 });
			}
			continuations.push(String(init?.body));
			return new Promise<Response>(() => undefined);
		});
		const { result } = renderHook(() =>
			useWorkspaceChatClient({
				chatId: "chat-1",
				workspaceId: "workspace-1" as Id<"workspaces">,
			}),
		);
		result.current.chat.messages = [decodePendingAssistant()];

		let resuming!: Promise<void>;
		act(() => {
			resuming = result.current.chat.resumeStream();
		});
		// The live output lands while the SDK still reports the chat idle.
		let applying!: unknown;
		act(() => {
			applying = result.current.addToolOutput({
				tool: "list_local_directory",
				toolCallId: "local",
				output,
				options: { body: { continueRunId: "run-1", localCapabilitySession } },
			});
		});
		if (stopsDuringCheck) {
			await act(() => result.current.stopRequests(null));
			finishCheck();
		}
		await act(async () => {
			await applying;
		});
		expect(continuations).toHaveLength(0);
		if (outcome === "stays stopped when Stop lands first")
			await act(() => result.current.stopRequests(null));
		await act(async () => {
			attach();
			await resuming;
		});

		if (outcome !== "continues once after it") {
			expect(continuations).toHaveLength(0);
			return;
		}
		await waitFor(() => expect(continuations).toHaveLength(1));
		expect(["submitted", "streaming"]).toContain(result.current.chat.status);
	});
});
