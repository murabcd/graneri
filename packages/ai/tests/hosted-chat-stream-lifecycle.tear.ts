import { assert, choice, host, test } from "@anomaly/tear/mbt";
import { createHostedChatStreamBroadcast } from "../src/hosted-chat-stream-broadcast.mjs";
import { HOSTED_STREAM_START_CURSOR } from "../src/hosted-chat-stream-resume.mjs";

type Action =
	| { op: "start" }
	| { op: "close" }
	| { op: "fail" }
	| { op: "subscribe" };

const open = () => {
	const upstream = { cancelled: false };
	return {
		broadcast: createHostedChatStreamBroadcast(),
		started: false,
		upstream,
		ended: false,
		// An idle real upstream exposes whether disposal releases its resources.
		source: new ReadableStream<string>({
			cancel() {
				upstream.cancelled = true;
			},
		}),
	};
};

const stream = host({
	open,
	act(app: ReturnType<typeof open>, action: Action) {
		if (action.op === "close") {
			app.broadcast.close("disposed");
		} else if (action.op === "fail") {
			app.broadcast.fail(new Error("upstream failed"));
		} else if (action.op === "subscribe") {
			app.broadcast.subscribe(HOSTED_STREAM_START_CURSOR);
		} else if (!app.started) {
			app.started = true;
			try {
				const reader = app.broadcast.start(app.source).getReader();
				void reader.read().then(
					({ done }) => {
						app.ended = done;
					},
					() => {
						app.ended = true;
					},
				);
			} catch (error) {
				assert(
					error instanceof Error &&
						(error.message ===
							"Active stream broadcast could not attach: stream_failed." ||
							error.message ===
								"Active stream broadcast could not attach: subscriber_limit."),
					"only-unavailable-start-rejected",
				);
				app.ended = true;
			}
		}
	},
	observe: (app) => ({
		started: app.started,
		closed: app.broadcast.isClosed(),
		cancelled: app.upstream.cancelled,
		ended: app.ended,
	}),
	close(app) {
		app.broadcast.close();
	},
});

export default test<Action, undefined, { stream: typeof stream }>({
	id: "broadcast-disposal-order",
	maxSteps: 10,
	concurrency: 3,
	hosts: { stream },
	choices: () => [
		choice<Action>({ op: "start" }),
		choice<Action>({ op: "close" }),
		choice<Action>({ op: "fail" }),
		choice<Action>({ op: "subscribe" }, 2),
	],
	act: (w, action) => {
		w.hosts.stream.send(action);
	},
	check(w) {
		const snapshot = w.snapshots.stream;
		if (snapshot.started && (snapshot.closed || snapshot.ended)) {
			assert(snapshot.cancelled, "disposed-source-cancelled");
			assert(snapshot.ended, "disposed-downstream-ended");
		}
	},
});
