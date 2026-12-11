import {
	HOSTED_STREAM_START_CURSOR,
	readHostedStreamDelta,
} from "./hosted-chat-stream-resume.mjs";

export const HOSTED_STREAM_MAX_REPLAY_BYTES = 4 * 1024 * 1024;
export const HOSTED_STREAM_MAX_REPLAY_CHUNKS = 512;
export const HOSTED_STREAM_MAX_SUBSCRIBERS = 4;

const textEncoder = new TextEncoder();

// A chunk that cannot be measured counts as oversized, so it only stays in
// replay history while it is the newest entry.
const UNMEASURABLE_CHUNK_BYTES = HOSTED_STREAM_MAX_REPLAY_BYTES + 1;

const getSerializedByteLength = (value) => {
	try {
		const serialized = JSON.stringify(value);
		return serialized === undefined
			? UNMEASURABLE_CHUNK_BYTES
			: textEncoder.encode(serialized).byteLength;
	} catch {
		return UNMEASURABLE_CHUNK_BYTES;
	}
};

const getSerializedStringContentByteLength = (value) =>
	Math.max(0, getSerializedByteLength(value) - 2);

// Replay history uses the shared resume coalescing rule, so entry indexes match
// the positions clients count. Old entries fall out of the window; the newest
// entry always stays so a client at the live edge can resume.
const createReplayLog = () => {
	const entries = [];
	let bytes = 0;
	let firstEntryIndex = 0;

	const trim = () => {
		while (
			entries.length > 1 &&
			(bytes > HOSTED_STREAM_MAX_REPLAY_BYTES ||
				entries.length > HOSTED_STREAM_MAX_REPLAY_CHUNKS)
		) {
			bytes -= entries.shift().bytes;
			firstEntryIndex += 1;
		}
	};

	const append = (chunk) => {
		const delta = readHostedStreamDelta(chunk);
		const lastEntry = entries.at(-1);
		if (delta && lastEntry?.delta?.key === delta.key) {
			const deltaBytes = getSerializedStringContentByteLength(delta.text);
			const text = lastEntry.delta.text + delta.text;
			lastEntry.chunk = { ...lastEntry.chunk, [delta.field]: text };
			lastEntry.delta = { ...lastEntry.delta, text };
			lastEntry.bytes += deltaBytes;
			bytes += deltaBytes;
		} else {
			const entryBytes = getSerializedByteLength(chunk);
			entries.push({ bytes: entryBytes, chunk, delta });
			bytes += entryBytes;
		}
		trim();
	};

	// Returns the chunks after `position`, splitting the partially seen delta.
	const readFrom = ({ entryCount, deltaLength }) => {
		const endEntryIndex = firstEntryIndex + entries.length;
		if (entryCount === 0) {
			return firstEntryIndex === 0
				? { ok: true, chunks: entries.map((entry) => entry.chunk) }
				: { ok: false, reason: "replay_trimmed" };
		}
		const lastSeenIndex = entryCount - 1;
		if (lastSeenIndex >= endEntryIndex) {
			return { ok: false, reason: "invalid_position" };
		}
		if (lastSeenIndex < firstEntryIndex) {
			return { ok: false, reason: "replay_trimmed" };
		}
		const offset = lastSeenIndex - firstEntryIndex;
		const lastSeen = entries[offset];
		const lastSeenLength = lastSeen.delta?.text.length ?? 0;
		if (deltaLength > lastSeenLength) {
			return { ok: false, reason: "invalid_position" };
		}
		const chunks = entries.slice(offset + 1).map((entry) => entry.chunk);
		if (deltaLength < lastSeenLength) {
			chunks.unshift({
				...lastSeen.chunk,
				[lastSeen.delta.field]: lastSeen.delta.text.slice(deltaLength),
			});
		}
		return { ok: true, chunks };
	};

	return { append, readFrom };
};

export const createHostedChatStreamBroadcast = () => {
	const streamId = crypto.randomUUID();
	const subscribers = new Set();
	const capacityWaiters = new Set();
	const replayLog = createReplayLog();
	// Starting is separate from closing: a session disposed before its stream
	// starts closes an idle broadcast, and starting it later yields a closed
	// stream. `open` until the source completes, is closed, or fails.
	let broadcastStarted = false;
	let closure = "open";
	const isClosed = () => closure !== "open";
	let activeReader = null;

	const notifyCapacityChanged = () => {
		for (const resolve of capacityWaiters) {
			resolve();
		}
		capacityWaiters.clear();
	};

	const removeSubscriber = (subscriber) => {
		if (!subscriber.closed) {
			subscriber.closed = true;
			subscribers.delete(subscriber);
			notifyCapacityChanged();
		}
	};

	const closeSubscriber = (subscriber) => {
		if (subscriber.closed) {
			return;
		}
		subscriber.controller.close();
		removeSubscriber(subscriber);
	};

	const hasBroadcastCapacity = () =>
		Array.from(
			subscribers,
			(subscriber) =>
				subscriber.replayIndex >= subscriber.replayChunks.length &&
				(subscriber.controller.desiredSize ?? 0) > 0,
		).every(Boolean);

	const waitForBroadcastCapacity = async () => {
		while (!isClosed() && !hasBroadcastCapacity()) {
			await new Promise((resolve) => {
				capacityWaiters.add(resolve);
			});
		}
	};

	const complete = () => {
		if (isClosed()) {
			return;
		}
		closure = "completed";
		for (const subscriber of subscribers) {
			if (subscriber.replayIndex >= subscriber.replayChunks.length) {
				closeSubscriber(subscriber);
			}
		}
		activeReader = null;
		notifyCapacityChanged();
	};

	const close = (reason) => {
		const reader = activeReader;
		complete();
		void reader?.cancel(reason).catch(() => undefined);
	};

	const fail = (error) => {
		if (isClosed()) {
			return;
		}
		const reader = activeReader;
		closure = "failed";
		for (const subscriber of subscribers) {
			subscriber.controller.error(error);
			subscriber.closed = true;
		}
		subscribers.clear();
		activeReader = null;
		notifyCapacityChanged();
		void reader?.cancel(error).catch(() => undefined);
	};

	const subscribe = (position) => {
		if (closure === "failed") {
			return { ok: false, reason: "stream_failed" };
		}
		if (subscribers.size >= HOSTED_STREAM_MAX_SUBSCRIBERS) {
			return { ok: false, reason: "subscriber_limit" };
		}
		const replay = replayLog.readFrom(position);
		if (!replay.ok) {
			return replay;
		}

		const subscriber = {
			closed: false,
			controller: null,
			replayChunks: replay.chunks,
			replayIndex: 0,
		};
		const stream = new ReadableStream(
			{
				start(controller) {
					subscriber.controller = controller;
					subscribers.add(subscriber);
				},
				pull(controller) {
					const replayChunk = subscriber.replayChunks[subscriber.replayIndex];
					if (replayChunk !== undefined) {
						controller.enqueue(replayChunk);
						subscriber.replayIndex += 1;
					}
					if (
						isClosed() &&
						subscriber.replayIndex >= subscriber.replayChunks.length
					) {
						closeSubscriber(subscriber);
						return;
					}
					notifyCapacityChanged();
				},
				cancel() {
					removeSubscriber(subscriber);
				},
			},
			{ highWaterMark: 1 },
		);
		return { ok: true, stream };
	};

	const publish = (chunk) => {
		replayLog.append(chunk);
		for (const subscriber of subscribers) {
			subscriber.controller.enqueue(chunk);
		}
	};

	const start = (stream) => {
		if (broadcastStarted) {
			throw new Error("Active stream broadcast already started.");
		}
		broadcastStarted = true;
		const reader = stream.getReader();
		const initialSubscription = subscribe(HOSTED_STREAM_START_CURSOR);
		if (!initialSubscription.ok) {
			const error = new Error(
				`Active stream broadcast could not attach: ${initialSubscription.reason}.`,
			);
			void reader.cancel(error).catch(() => undefined);
			throw error;
		}
		if (isClosed()) {
			void reader.cancel().catch(() => undefined);
			return initialSubscription.stream;
		}
		activeReader = reader;
		void (async () => {
			try {
				for (;;) {
					await waitForBroadcastCapacity();
					if (isClosed()) {
						return;
					}
					const { done, value } = await reader.read();
					if (done) {
						complete();
						return;
					}
					await waitForBroadcastCapacity();
					if (isClosed()) {
						return;
					}
					publish(value);
				}
			} catch (error) {
				fail(error);
			}
		})();

		return initialSubscription.stream;
	};

	return {
		close,
		fail,
		isClosed,
		start,
		streamId,
		subscribe,
	};
};
