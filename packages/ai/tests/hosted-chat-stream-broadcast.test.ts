import { describe, expect, it } from "vitest";
import {
	createHostedChatStreamBroadcast,
	HOSTED_STREAM_MAX_REPLAY_BYTES,
	HOSTED_STREAM_MAX_REPLAY_CHUNKS,
	HOSTED_STREAM_MAX_SUBSCRIBERS,
} from "../src/hosted-chat-stream-broadcast.mjs";
import {
	advanceHostedStreamCursor,
	HOSTED_STREAM_START_CURSOR,
	type HostedStreamChunk,
	type HostedStreamCursor,
	type HostedStreamPosition,
} from "../src/hosted-chat-stream-resume.mjs";

type TestChunk = HostedStreamChunk & {
	id?: string;
	toolCallId?: string;
	delta?: string;
	inputTextDelta?: string;
	index?: number;
	value?: string;
};

const collectStream = async <T>(stream: ReadableStream<T>) => {
	const values: T[] = [];
	for await (const value of stream) {
		values.push(value);
	}
	return values;
};

const flushMicrotasks = async () => {
	for (let index = 0; index < 5; index += 1) {
		await Promise.resolve();
	}
};

const streamOf = (chunks: TestChunk[]) =>
	new ReadableStream<TestChunk>(
		{
			start(controller) {
				for (const chunk of chunks) {
					controller.enqueue(chunk);
				}
				controller.close();
			},
		},
		{ highWaterMark: 0 },
	);

const subscribeOrThrow = (
	broadcast: ReturnType<typeof createHostedChatStreamBroadcast>,
	position: HostedStreamPosition,
) => {
	const subscription = broadcast.subscribe<TestChunk>(position);
	if (!subscription.ok) {
		throw new Error(`Subscription failed: ${subscription.reason}`);
	}
	return subscription.stream;
};

const cursorAfter = (chunks: TestChunk[]): HostedStreamCursor =>
	chunks.reduce(advanceHostedStreamCursor, HOSTED_STREAM_START_CURSOR);

const textOf = (chunks: TestChunk[]) =>
	chunks.map((chunk) => chunk.delta ?? "").join("");

describe("hosted chat stream broadcast", () => {
	it("does not read another upstream chunk without subscriber demand", async () => {
		const broadcast = createHostedChatStreamBroadcast();
		let pullCount = 0;
		const source = new ReadableStream<number>(
			{
				pull(controller) {
					pullCount += 1;
					controller.enqueue(pullCount);
					if (pullCount === 2) {
						controller.close();
					}
				},
			},
			{ highWaterMark: 0 },
		);
		const reader = broadcast.start(source).getReader();
		await flushMicrotasks();

		expect(pullCount).toBe(1);
		await expect(reader.read()).resolves.toEqual({ done: false, value: 1 });
		await flushMicrotasks();
		expect(pullCount).toBe(2);
		await expect(reader.read()).resolves.toEqual({ done: false, value: 2 });
		await expect(reader.read()).resolves.toEqual({
			done: true,
			value: undefined,
		});
	});

	it("resumes a client cursor inside a coalesced delta without repeating text", async () => {
		const broadcast = createHostedChatStreamBroadcast();
		const chunks: TestChunk[] = [
			{ type: "text-start", id: "text-1" },
			{ type: "text-delta", id: "text-1", delta: "Hel" },
			{ type: "text-delta", id: "text-1", delta: "lo" },
			{ type: "text-delta", id: "text-1", delta: " world" },
			{ type: "text-end", id: "text-1" },
		];
		await collectStream(broadcast.start(streamOf(chunks)));

		const received = chunks.slice(0, 3);
		const resumed = await collectStream(
			subscribeOrThrow(broadcast, cursorAfter(received)),
		);

		expect(resumed).toEqual([
			{ type: "text-delta", id: "text-1", delta: " world" },
			{ type: "text-end", id: "text-1" },
		]);
		expect(textOf([...received, ...resumed])).toBe("Hello world");
		expect(cursorAfter([...received, ...resumed])).toEqual(cursorAfter(chunks));
	});

	it("coalesces tool input deltas by their input text field", async () => {
		const broadcast = createHostedChatStreamBroadcast();
		const chunks: TestChunk[] = [
			{ type: "tool-input-start", toolCallId: "call-1" },
			{
				type: "tool-input-delta",
				toolCallId: "call-1",
				inputTextDelta: '{"a"',
			},
			{ type: "tool-input-delta", toolCallId: "call-1", inputTextDelta: ":1}" },
		];
		await collectStream(broadcast.start(streamOf(chunks)));

		await expect(
			collectStream(subscribeOrThrow(broadcast, HOSTED_STREAM_START_CURSOR)),
		).resolves.toEqual([
			{ type: "tool-input-start", toolCallId: "call-1" },
			{
				type: "tool-input-delta",
				toolCallId: "call-1",
				inputTextDelta: '{"a":1}',
			},
		]);
		await expect(
			collectStream(
				subscribeOrThrow(broadcast, cursorAfter(chunks.slice(0, 2))),
			),
		).resolves.toEqual([
			{ type: "tool-input-delta", toolCallId: "call-1", inputTextDelta: ":1}" },
		]);
	});

	it("keeps a recent replay window once history exceeds the chunk cap", async () => {
		const broadcast = createHostedChatStreamBroadcast();
		const chunks = Array.from(
			{ length: HOSTED_STREAM_MAX_REPLAY_CHUNKS + 10 },
			(_, index): TestChunk => ({ type: "data-event", index }),
		);
		await expect(
			collectStream(broadcast.start(streamOf(chunks))),
		).resolves.toHaveLength(chunks.length);

		expect(broadcast.subscribe(HOSTED_STREAM_START_CURSOR)).toEqual({
			ok: false,
			reason: "replay_trimmed",
		});
		const resumed = await collectStream(
			subscribeOrThrow(broadcast, cursorAfter(chunks.slice(0, -3))),
		);
		expect(resumed).toEqual(chunks.slice(-3));
	});

	it("keeps the newest entry even when it alone exceeds the byte cap", async () => {
		const broadcast = createHostedChatStreamBroadcast();
		const chunks: TestChunk[] = [
			{ type: "data-event", value: "small" },
			{ type: "data-event", value: "x".repeat(HOSTED_STREAM_MAX_REPLAY_BYTES) },
		];
		await collectStream(broadcast.start(streamOf(chunks)));

		expect(broadcast.subscribe(HOSTED_STREAM_START_CURSOR)).toEqual({
			ok: false,
			reason: "replay_trimmed",
		});
		await expect(
			collectStream(subscribeOrThrow(broadcast, cursorAfter(chunks))),
		).resolves.toEqual([]);
	});

	it("rejects positions the stream never reached", async () => {
		const broadcast = createHostedChatStreamBroadcast();
		await collectStream(
			broadcast.start(
				streamOf([{ type: "text-delta", id: "text-1", delta: "hi" }]),
			),
		);

		expect(broadcast.subscribe({ entryCount: 2, deltaLength: 0 })).toEqual({
			ok: false,
			reason: "invalid_position",
		});
		expect(broadcast.subscribe({ entryCount: 1, deltaLength: 3 })).toEqual({
			ok: false,
			reason: "invalid_position",
		});
	});

	it("rejects excess subscribers without retaining another stream", async () => {
		const broadcast = createHostedChatStreamBroadcast();
		const retainedStreams = Array.from(
			{ length: HOSTED_STREAM_MAX_SUBSCRIBERS },
			() => subscribeOrThrow(broadcast, HOSTED_STREAM_START_CURSOR),
		);

		expect(broadcast.subscribe(HOSTED_STREAM_START_CURSOR)).toEqual({
			ok: false,
			reason: "subscriber_limit",
		});
		broadcast.close();
		await Promise.all(retainedStreams.map(collectStream));
	});

	it("cancels the upstream reader when a blocked broadcast closes", async () => {
		let cancelReason: unknown;
		const source = new ReadableStream(
			{
				pull(controller) {
					controller.enqueue("chunk");
				},
				cancel(reason) {
					cancelReason = reason;
				},
			},
			{ highWaterMark: 0 },
		);
		const broadcast = createHostedChatStreamBroadcast();
		broadcast.start(source);
		await flushMicrotasks();

		broadcast.close("cleanup");
		await flushMicrotasks();

		expect(cancelReason).toBe("cleanup");
	});
});
