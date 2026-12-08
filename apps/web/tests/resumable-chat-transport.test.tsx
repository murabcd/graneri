import { createHostedStreamIdentityChunk } from "@workspace/ai/hosted-chat-stream-resume";
import {
	APICallError,
	type ChatTransport,
	type UIMessage,
	type UIMessageChunk,
} from "ai";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
	ChatSendUnconfirmedError,
	type ChatStreamConnectRequest,
	ChatStreamUnavailableError,
	ResumableChatTransport,
	type ResumableChatTransportOptions,
} from "../src/lib/resumable-chat-transport";

const identity = createHostedStreamIdentityChunk("stream-1");

const sseResponse = (chunks: unknown[]) =>
	new Response(
		chunks.map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`).join(""),
		{ status: 200, headers: { "Content-Type": "text/event-stream" } },
	);

// A live response that delivers `chunks` and then loses its connection.
const droppedStream = (chunks: unknown[]) => {
	const pending = [...chunks];
	return new ReadableStream<UIMessageChunk>(
		{
			pull(controller) {
				const chunk = pending.shift();
				if (chunk === undefined) {
					controller.error(new TypeError("network error"));
					return;
				}
				controller.enqueue(chunk as UIMessageChunk);
			},
		},
		{ highWaterMark: 0 },
	);
};

const createTransport = (
	initialStream: ReadableStream<UIMessageChunk>,
	connect: (request: ChatStreamConnectRequest) => Promise<Response>,
	onReconnectChange?: ResumableChatTransportOptions<UIMessage>["onReconnectChange"],
) => {
	const transport: ChatTransport<UIMessage> = {
		sendMessages: async () => initialStream,
		reconnectToStream: async () => null,
	};
	return new ResumableChatTransport({ transport, connect, onReconnectChange });
};

const send = (transport: ResumableChatTransport<UIMessage>) =>
	transport.sendMessages({
		abortSignal: undefined,
		chatId: "chat-1",
		messageId: undefined,
		messages: [],
		trigger: "submit-message",
	});

const collect = async (stream: ReadableStream<UIMessageChunk>) => {
	const chunks: UIMessageChunk[] = [];
	for await (const chunk of stream) {
		chunks.push(chunk);
	}
	return chunks;
};

afterEach(() => {
	vi.useRealTimers();
});

describe("ResumableChatTransport", () => {
	it("resumes a dropped stream from the delivered position", async () => {
		const connect = vi.fn(async () =>
			sseResponse([
				identity,
				{ type: "text-delta", id: "text-1", delta: "lo" },
				{ type: "text-end", id: "text-1" },
			]),
		);
		const transport = createTransport(
			droppedStream([
				identity,
				{ type: "text-start", id: "text-1" },
				{ type: "text-delta", id: "text-1", delta: "Hel" },
			]),
			connect,
		);

		await expect(collect(await send(transport))).resolves.toEqual([
			{ type: "text-start", id: "text-1" },
			{ type: "text-delta", id: "text-1", delta: "Hel" },
			{ type: "text-delta", id: "text-1", delta: "lo" },
			{ type: "text-end", id: "text-1" },
		]);
		expect(connect).toHaveBeenCalledTimes(1);
		expect(connect.mock.calls[0]?.[0]).toMatchObject({
			chatId: "chat-1",
			resumeFrom: { streamId: "stream-1", entryCount: 2, deltaLength: 3 },
		});
	});

	it("retries retryable reconnect failures with backoff", async () => {
		vi.useFakeTimers();
		const connect = vi
			.fn<(request: ChatStreamConnectRequest) => Promise<Response>>()
			.mockResolvedValueOnce(new Response("busy", { status: 503 }))
			.mockResolvedValueOnce(sseResponse([identity, { type: "finish" }]));
		const transport = createTransport(droppedStream([identity]), connect);

		const result = collect(await send(transport));
		await vi.advanceTimersByTimeAsync(1_000);

		await expect(result).resolves.toEqual([{ type: "finish" }]);
		expect(connect).toHaveBeenCalledTimes(2);
	});

	it("ends cleanly when the server no longer has the stream", async () => {
		const transport = createTransport(
			droppedStream([identity, { type: "start" }]),
			async () => new Response(null, { status: 204 }),
		);

		await expect(collect(await send(transport))).resolves.toEqual([
			{ type: "start" },
		]);
	});

	it("does not resume a stream without a hosted identity", async () => {
		const connect = vi.fn();
		const transport = createTransport(
			droppedStream([{ type: "start" }]),
			connect,
		);

		await expect(collect(await send(transport))).rejects.toThrow(
			"network error",
		);
		expect(connect).not.toHaveBeenCalled();
	});

	it("reports the stream unavailable once the retry budget is spent", async () => {
		vi.useFakeTimers();
		const connect = vi.fn(async () => {
			throw new TypeError("Failed to fetch");
		});
		const transport = createTransport(droppedStream([identity]), connect);
		const rejected = expect(
			collect(await send(transport)),
		).rejects.toBeInstanceOf(ChatStreamUnavailableError);
		await vi.runAllTimersAsync();
		await rejected;
		expect(connect).toHaveBeenCalledTimes(12);
	});

	it("stops retrying immediately on Stop", async () => {
		vi.useFakeTimers();
		const connect = vi.fn(async () => {
			throw new TypeError("Failed to fetch");
		});
		const transport = createTransport(droppedStream([identity]), connect);
		const abort = new AbortController();
		const stream = await transport.sendMessages({
			abortSignal: abort.signal,
			chatId: "chat-1",
			messageId: undefined,
			messages: [],
			trigger: "submit-message",
		});
		const rejected = expect(collect(stream)).rejects.toThrow("stopped");
		await vi.advanceTimersByTimeAsync(0);
		abort.abort(new Error("stopped"));
		await rejected;
		await vi.runAllTimersAsync();
		expect(connect).toHaveBeenCalledTimes(1);
	});

	it("shows the server's message when a reconnect is refused", async () => {
		const transport = createTransport(
			droppedStream([identity]),
			async () =>
				new Response(JSON.stringify({ error: "Cursor unavailable." }), {
					status: 409,
				}),
		);
		await expect(collect(await send(transport))).rejects.toThrow(
			"Cursor unavailable.",
		);
	});
	it("waits for the persisted reply when the replay no longer reaches the position", async () => {
		const trimmedReplay = () =>
			new Response(
				JSON.stringify({
					error: "Active stream replay no longer reaches this position.",
					errorCode: "replay_trimmed",
				}),
				{ status: 409 },
			);
		const midStream = createTransport(droppedStream([identity]), async () =>
			trimmedReplay(),
		);
		await expect(collect(await send(midStream))).rejects.toBeInstanceOf(
			ChatStreamUnavailableError,
		);

		// A reload reattaches from the start, which a long reply has trimmed.
		const reload = createTransport(droppedStream([]), async () =>
			trimmedReplay(),
		);
		await expect(
			reload.reconnectToStream({ chatId: "chat-1" }),
		).rejects.toBeInstanceOf(ChatStreamUnavailableError);
	});

	it("marks a send without an acceptance receipt as unconfirmed, with readable text", async () => {
		const transport = new ResumableChatTransport({
			transport: {
				sendMessages: async () => {
					throw new APICallError({
						message: "<html>502</html>",
						url: "/api/chat",
						requestBodyValues: undefined,
						statusCode: 502,
						responseBody: "<html>502</html>",
					});
				},
				reconnectToStream: async () => null,
			},
			connect: async () => new Response(null, { status: 204 }),
		});

		const sent = send(transport);
		await expect(sent).rejects.toBeInstanceOf(ChatSendUnconfirmedError);
		await expect(sent).rejects.toThrow(
			"Something went wrong. Please try again.",
		);
	});

	it("keeps a Stop before acceptance an abort, not an unconfirmed send", async () => {
		const abort = new AbortController();
		const stopped = new DOMException("stopped", "AbortError");
		const transport = new ResumableChatTransport({
			transport: {
				sendMessages: async () => {
					abort.abort(stopped);
					throw stopped;
				},
				reconnectToStream: async () => null,
			},
			connect: async () => new Response(null, { status: 204 }),
		});

		await expect(
			transport.sendMessages({
				abortSignal: abort.signal,
				chatId: "chat-1",
				messageId: undefined,
				messages: [],
				trigger: "submit-message",
			}),
		).rejects.toBe(stopped);
	});

	it("does not show a raw non-JSON body as the error", async () => {
		const transport = createTransport(
			droppedStream([identity]),
			async () =>
				new Response("<!doctype html><title>502 Bad Gateway</title>", {
					status: 400,
				}),
		);
		await expect(collect(await send(transport))).rejects.toThrow(
			"Something went wrong. Please try again.",
		);
	});

	it("reports retry progress until the reattached stream proves its identity", async () => {
		vi.useFakeTimers();
		const onReconnectChange = vi.fn();
		const connect = vi
			.fn<(request: ChatStreamConnectRequest) => Promise<Response>>()
			.mockResolvedValueOnce(new Response("busy", { status: 503 }))
			.mockResolvedValueOnce(sseResponse([identity, { type: "finish" }]));
		const transport = createTransport(
			droppedStream([identity]),
			connect,
			onReconnectChange,
		);

		const result = collect(await send(transport));
		await vi.advanceTimersByTimeAsync(1_000);
		await expect(result).resolves.toEqual([{ type: "finish" }]);

		expect(
			onReconnectChange.mock.calls
				.map(([, progress]) => progress)
				.filter(Boolean),
		).toEqual([
			{ attempt: 1, maxAttempts: 12, reason: "network" },
			{ attempt: 2, maxAttempts: 12, reason: "server-busy" },
		]);
		expect(onReconnectChange).toHaveBeenLastCalledWith("chat-1", null);
	});

	it("shows no progress for a healthy reload replay", async () => {
		const onReconnectChange = vi.fn();
		const transport = createTransport(
			droppedStream([]),
			async () => sseResponse([identity, { type: "finish" }]),
			onReconnectChange,
		);
		const stream = await transport.reconnectToStream({ chatId: "chat-1" });
		if (stream) await collect(stream);
		expect(
			onReconnectChange.mock.calls.every(([, progress]) => progress === null),
		).toBe(true);
	});
});
