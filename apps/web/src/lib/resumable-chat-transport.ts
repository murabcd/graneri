import {
	advanceHostedStreamCursor,
	HOSTED_STREAM_START_CURSOR,
	type HostedStreamCursor,
	type HostedStreamResumePoint,
	isHostedStreamReplayUnavailableCode,
	readHostedStreamIdentity,
} from "@workspace/ai/hosted-chat-stream-resume";
import {
	APICallError,
	type ChatTransport,
	parseJsonEventStream,
	type UIMessage,
	type UIMessageChunk,
	uiMessageChunkSchema,
} from "ai";
import { CHAT_GENERIC_ERROR_MESSAGE } from "@/lib/chat-error-message";
import { readHostedApiError } from "@/lib/hosted-api-error";

export type ChatStreamConnectRequest = {
	chatId: string;
	resumeFrom: HostedStreamResumePoint | null;
	signal: AbortSignal;
};

export type ChatStreamReconnectProgress = {
	attempt: number;
	maxAttempts: number;
	reason: "network" | "server-busy";
};

export type ResumableChatTransportOptions<UI_MESSAGE extends UIMessage> = {
	transport: ChatTransport<UI_MESSAGE>;
	connect: (request: ChatStreamConnectRequest) => Promise<Response>;
	// Retry progress for a chat; null once the stream is reattached or ends.
	onReconnectChange?: (
		chatId: string,
		progress: ChatStreamReconnectProgress | null,
	) => void;
};

const MAX_CONNECT_ATTEMPTS = 12;
const BASE_RETRY_DELAY_MS = 300;
const RETRY_DELAY_GROWTH = 1.5;
const MAX_RETRY_DELAY_MS = 5_000;
// A reconnect that has not answered within this time counts as a failure.
const CONNECT_TIMEOUT_MS = 60_000;

// Exponential backoff with ±20% jitter so reconnecting clients spread out.
const getRetryDelayMs = (attempt: number) =>
	Math.min(
		BASE_RETRY_DELAY_MS * RETRY_DELAY_GROWTH ** attempt,
		MAX_RETRY_DELAY_MS,
	) *
	(0.8 + Math.random() * 0.4);

// A lost connection: fetch reports it as a TypeError (while connecting and
// while reading the body), an expired connect deadline as a TimeoutError, and
// any failure while the browser is offline counts too.
const isNetworkError = (error: unknown) => {
	if (typeof navigator !== "undefined" && navigator.onLine === false) {
		return true;
	}
	if (error instanceof DOMException && error.name === "TimeoutError") {
		return true;
	}
	if (!(error instanceof TypeError)) {
		return false;
	}
	const message = error.message.toLowerCase();
	return (
		message.includes("fetch") ||
		message.includes("network") ||
		message === "load failed"
	);
};

const isRetryableStatus = (status: number) =>
	status === 408 || status === 425 || status === 429 || status >= 500;

// Seconds or an HTTP date, as servers send in `Retry-After`.
const getRetryAfterMs = (response: Response) => {
	const value = response.headers.get("Retry-After");
	if (!value) return null;
	const seconds = Number(value);
	if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000);
	const date = Date.parse(value);
	return Number.isNaN(date) ? null : Math.max(0, date - Date.now());
};

class ChatStreamResponseError extends Error {
	readonly errorCode: string | null;

	constructor(body: string) {
		const { errorCode, message } = readHostedApiError(
			body,
			CHAT_GENERIC_ERROR_MESSAGE,
		);
		super(message);
		this.name = "ChatStreamResponseError";
		this.errorCode = errorCode;
	}
}

// The live stream could not be reattached after every retry. The reply may
// still be running on the server; callers wait for its persisted result.
export class ChatStreamUnavailableError extends Error {
	constructor(cause: unknown) {
		super("The live reply stream could not be reattached.", { cause });
		this.name = "ChatStreamUnavailableError";
	}
}

// The send failed before its response confirmed acceptance (a refusal, a
// network failure, or a lost receipt). The server may still have saved its
// message, so a retry re-sends the same message id, which the server stores
// once.
export class ChatSendUnconfirmedError extends Error {
	constructor(message: string, cause: unknown) {
		super(message, { cause });
		this.name = "ChatSendUnconfirmedError";
	}
}

const waitForRetry = (delayMs: number, signal: AbortSignal) =>
	new Promise<void>((resolve, reject) => {
		if (signal.aborted) {
			reject(signal.reason);
			return;
		}
		const handleAbort = () => {
			clearTimeout(timer);
			reject(signal.reason);
		};
		const timer = setTimeout(() => {
			signal.removeEventListener("abort", handleAbort);
			resolve();
		}, delayMs);
		signal.addEventListener("abort", handleAbort, { once: true });
	});

const parseChatStreamResponse = (body: ReadableStream<Uint8Array>) =>
	parseJsonEventStream({
		stream: body,
		schema: uiMessageChunkSchema,
	}).pipeThrough(
		new TransformStream({
			transform(chunk, controller) {
				if (!chunk.success) {
					throw chunk.error;
				}
				controller.enqueue(chunk.value);
			},
		}),
	);

// Keeps a hosted reply streaming across dropped connections, reporting retry
// progress. Every hosted response starts with its broadcast identity;
// the transport counts what it delivered and, when the connection drops,
// reconnects from that position so the SDK keeps reading one uninterrupted
// stream. Resumes the SDK requests itself (after a reload) are full replays.
export class ResumableChatTransport<UI_MESSAGE extends UIMessage>
	implements ChatTransport<UI_MESSAGE>
{
	readonly resumeStreamIsReplay = true;
	readonly #transport: ChatTransport<UI_MESSAGE>;
	readonly #connect: ResumableChatTransportOptions<UI_MESSAGE>["connect"];
	readonly #onReconnectChange: ResumableChatTransportOptions<UI_MESSAGE>["onReconnectChange"];

	constructor({
		transport,
		connect,
		onReconnectChange,
	}: ResumableChatTransportOptions<UI_MESSAGE>) {
		this.#transport = transport;
		this.#connect = connect;
		this.#onReconnectChange = onReconnectChange;
	}

	async sendMessages(
		options: Parameters<ChatTransport<UI_MESSAGE>["sendMessages"]>[0],
	): Promise<ReadableStream<UIMessageChunk>> {
		let stream: ReadableStream<UIMessageChunk>;
		try {
			stream = await this.#transport.sendMessages(options);
		} catch (error) {
			// A Stop is not a failed send.
			if (options.abortSignal?.aborted) throw error;
			// The SDK reports a failed response with its raw body.
			throw new ChatSendUnconfirmedError(
				APICallError.isInstance(error) && error.responseBody !== undefined
					? readHostedApiError(error.responseBody, CHAT_GENERIC_ERROR_MESSAGE)
							.message
					: error instanceof Error
						? error.message
						: CHAT_GENERIC_ERROR_MESSAGE,
				error,
			);
		}
		return this.#createResumableStream(stream, options);
	}

	async reconnectToStream(
		options: Parameters<ChatTransport<UI_MESSAGE>["reconnectToStream"]>[0],
	): Promise<ReadableStream<UIMessageChunk> | null> {
		try {
			const stream = await this.#connectWithRetry({
				chatId: options.chatId,
				resumeFrom: null,
				signal: options.abortSignal ?? new AbortController().signal,
			});
			if (stream) return this.#createResumableStream(stream, options);
			this.#onReconnectChange?.(options.chatId, null);
			return null;
		} catch (error) {
			this.#onReconnectChange?.(options.chatId, null);
			throw error;
		}
	}

	// Returns null when the server has nothing to attach (204).
	async #connectWithRetry(
		request: ChatStreamConnectRequest,
	): Promise<ReadableStream<UIMessageChunk> | null> {
		let lastError: unknown;
		let retryDelayMs: number | null = null;
		let reason: ChatStreamReconnectProgress["reason"] = "network";
		for (let attempt = 0; attempt < MAX_CONNECT_ATTEMPTS; attempt += 1) {
			// A healthy reload replay (first attempt, no cursor) shows no progress.
			if (request.resumeFrom !== null || attempt > 0) {
				this.#onReconnectChange?.(request.chatId, {
					attempt: attempt + 1,
					maxAttempts: MAX_CONNECT_ATTEMPTS,
					reason,
				});
			}
			if (attempt > 0) {
				await waitForRetry(
					retryDelayMs ?? getRetryDelayMs(attempt - 1),
					request.signal,
				);
			}
			retryDelayMs = null;
			let response: Response;
			try {
				response = await this.#connectWithDeadline(request);
			} catch (error) {
				if (request.signal.aborted || !isNetworkError(error)) {
					throw error;
				}
				lastError = error;
				continue;
			}
			if (response.status === 204) {
				return null;
			}
			if (response.ok && response.body) {
				return parseChatStreamResponse(response.body);
			}
			const responseError = new ChatStreamResponseError(await response.text());
			// The server can no longer replay to this position; the reply is still
			// saved, so the caller waits for it instead of failing.
			if (isHostedStreamReplayUnavailableCode(responseError.errorCode)) {
				throw new ChatStreamUnavailableError(responseError);
			}
			if (!isRetryableStatus(response.status)) {
				throw responseError;
			}
			lastError = responseError;
			reason =
				response.status === 429 || response.status === 503
					? "server-busy"
					: "network";
			retryDelayMs = getRetryAfterMs(response);
		}
		throw new ChatStreamUnavailableError(lastError);
	}

	// The deadline covers only the wait for response headers; the same signal
	// also governs the body, which may legitimately stream for minutes.
	async #connectWithDeadline(request: ChatStreamConnectRequest) {
		const controller = new AbortController();
		const abort = () => controller.abort(request.signal.reason);
		if (request.signal.aborted) abort();
		else request.signal.addEventListener("abort", abort, { once: true });
		const deadline = setTimeout(
			() =>
				controller.abort(
					new DOMException("Reconnect timed out.", "TimeoutError"),
				),
			CONNECT_TIMEOUT_MS,
		);
		try {
			return await this.#connect({ ...request, signal: controller.signal });
		} finally {
			clearTimeout(deadline);
		}
	}

	#createResumableStream(
		initialStream: ReadableStream<UIMessageChunk>,
		{ abortSignal, chatId }: { abortSignal?: AbortSignal; chatId: string },
	): ReadableStream<UIMessageChunk> {
		const cancelController = new AbortController();
		const signal = abortSignal
			? AbortSignal.any([abortSignal, cancelController.signal])
			: cancelController.signal;
		let reader = initialStream.getReader();
		let awaitingIdentity = true;
		let streamId: string | null = null;
		let cursor: HostedStreamCursor = HOSTED_STREAM_START_CURSOR;
		const clearReconnect = () => this.#onReconnectChange?.(chatId, null);
		signal.addEventListener("abort", clearReconnect, { once: true });

		const reconnect = async (resumeStreamId: string) => {
			const stream = await this.#connectWithRetry({
				chatId,
				resumeFrom: {
					deltaLength: cursor.deltaLength,
					entryCount: cursor.entryCount,
					streamId: resumeStreamId,
				},
				signal,
			});
			if (!stream) {
				return false;
			}
			reader = stream.getReader();
			awaitingIdentity = true;
			return true;
		};

		return new ReadableStream<UIMessageChunk>(
			{
				async pull(controller) {
					try {
						for (;;) {
							let result: ReadableStreamReadResult<UIMessageChunk>;
							try {
								result = await reader.read();
							} catch (error) {
								if (
									streamId === null ||
									signal.aborted ||
									!isNetworkError(error)
								) {
									throw error;
								}
								if (!(await reconnect(streamId))) {
									clearReconnect();
									controller.close();
									return;
								}
								continue;
							}
							if (result.done) {
								clearReconnect();
								controller.close();
								return;
							}
							const chunk = result.value;
							if (awaitingIdentity) {
								awaitingIdentity = false;
								const chunkStreamId = readHostedStreamIdentity(chunk);
								if (streamId !== null && chunkStreamId !== streamId) {
									throw new Error("Reconnected to a different active stream.");
								}
								// Progress ends only once the stream proves it is the same one.
								clearReconnect();
								if (chunkStreamId !== null) {
									streamId = chunkStreamId;
									continue;
								}
							}
							if (streamId !== null) {
								cursor = advanceHostedStreamCursor(cursor, chunk);
							}
							controller.enqueue(chunk);
							return;
						}
					} catch (error) {
						clearReconnect();
						throw error;
					}
				},
				cancel(reason) {
					cancelController.abort(reason);
					clearReconnect();
					return reader.cancel(reason);
				},
			},
			{ highWaterMark: 0 },
		);
	}
}
