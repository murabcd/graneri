import { assert, choice, expect, host, test } from "@anomaly/tear/mbt";
import type { UIMessageChunk } from "ai";
import { createHostedChatStreamBroadcast } from "../src/hosted-chat-stream-broadcast.mjs";
import {
	advanceHostedStreamCursor,
	HOSTED_STREAM_START_CURSOR,
	readHostedStreamDelta,
} from "../src/hosted-chat-stream-resume.mjs";

type Delta = Extract<
	UIMessageChunk,
	{ type: "text-delta" | "reasoning-delta" | "tool-input-delta" }
>;
type Action =
	| { op: "emit"; type: Delta["type"]; units: number[] }
	| { op: "resume"; prefix: number };

const cursorAfter = (chunks: Delta[]) =>
	chunks.reduce(advanceHostedStreamCursor, HOSTED_STREAM_START_CURSOR);

// Compare the actual character stream, allowing transport frames to coalesce.
// UTF-16 units match the cursor's string-length contract.
const contentOf = (chunks: Delta[]) =>
	chunks.flatMap((chunk) => {
		const delta = readHostedStreamDelta(chunk);
		assert(delta, "generated-delta-readable");
		return delta.text.split("").map((unit) => [delta.key, unit.charCodeAt(0)]);
	});

const open = () => {
	const channel = new TransformStream<Delta, Delta>();
	const broadcast = createHostedChatStreamBroadcast();
	const received: Delta[] = [];
	const replays: { prefix: number; chunks: Delta[]; minimum: number }[] = [];
	return {
		broadcast,
		writer: channel.writable.getWriter(),
		reader: broadcast.start(channel.readable).getReader(),
		// Only delivery receipts: no copy of the replay log or its coalescing rules.
		received,
		replays,
	};
};

const stream = host({
	open,
	async act(app: ReturnType<typeof open>, action: Action) {
		if (action.op === "emit") {
			const text = String.fromCharCode(...action.units);
			const chunk: Delta =
				action.type === "tool-input-delta"
					? { type: action.type, toolCallId: "tool", inputTextDelta: text }
					: { type: action.type, id: "part", delta: text };
			const reading = app.reader.read();
			await app.writer.write(chunk);
			const result = await reading;
			assert(!result.done, "live-delivery-open");
			app.received.push(result.value);
			return;
		}
		const received = app.received.slice();
		const prefix = action.prefix % (received.length + 1);
		let cursor = cursorAfter(received.slice(0, prefix));
		const end = cursorAfter(received);
		const subscription = app.broadcast.subscribe<Delta>(cursor);
		assert(subscription.ok, "recent-cursor-accepted");
		const reader = subscription.stream.getReader();
		const replayed: Delta[] = [];
		try {
			while (
				cursor.entryCount < end.entryCount ||
				(cursor.entryCount === end.entryCount &&
					cursor.deltaLength < end.deltaLength)
			) {
				const result = await reader.read();
				assert(!result.done, "replay-reaches-live-edge");
				replayed.push(result.value);
				cursor = advanceHostedStreamCursor(cursor, result.value);
			}
			app.replays.push({
				prefix,
				chunks: replayed,
				minimum: contentOf(received.slice(prefix)).length,
			});
		} finally {
			await reader.cancel();
		}
	},
	observe: (app) => ({
		delivered: app.received.length,
		cursor: cursorAfter(app.received),
		replays: app.replays.map(({ chunks, prefix, minimum }) => {
			const actual = contentOf(chunks);
			return {
				actual,
				expected: contentOf(app.received.slice(prefix)).slice(0, actual.length),
				minimum,
			};
		}),
	}),
	close(app) {
		app.broadcast.close();
	},
});

export default test<Action, undefined, { stream: typeof stream }>({
	id: "broadcast-reconnect-content",
	maxSteps: 10,
	concurrency: 3,
	hosts: { stream },
	choices: () => [
		choice<Action>({
			op: "emit",
			type: "text-delta",
			units: [0x61],
		}),
		choice<Action>({
			op: "emit",
			type: "text-delta",
			units: [0xd83d],
		}),
		choice<Action>({
			op: "emit",
			type: "text-delta",
			units: [0xde00],
		}),
		choice<Action>({
			op: "emit",
			type: "reasoning-delta",
			units: [0x62],
		}),
		choice<Action>({
			op: "emit",
			type: "tool-input-delta",
			units: [0x7b, 0x7d],
		}),
		choice<Action>({ op: "resume", prefix: 0 }),
		choice<Action>({ op: "resume", prefix: 1 }),
		choice<Action>({ op: "resume", prefix: 2 }),
	],
	act: (w, action) => {
		w.hosts.stream.send(action);
	},
	check(w) {
		for (const replay of w.snapshots.stream.replays) {
			expect(replay.actual, "replay-without-loss-or-duplication").toEqual(
				replay.expected,
			);
			assert(
				replay.actual.length >= replay.minimum,
				"replay-covers-requested-tail",
			);
		}
	},
});
