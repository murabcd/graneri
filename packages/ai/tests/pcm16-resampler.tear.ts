import { choice, expect, host, test } from "@anomaly/tear/mbt";
import { createPcm16Resampler } from "../src/pcm16-resampler.mjs";

type Action = { op: "feed"; bytes: number[] } | { op: "restart" };

const rates = [
	[48_000, 24_000],
	[44_100, 24_000],
	[16_000, 24_000],
] as const;

const open = () => ({
	// Receipts are needed because the resamplers deliberately hide their buffers.
	input: Buffer.alloc(0),
	streams: rates.map(([input, output]) => ({
		resample: createPcm16Resampler(input, output),
		output: Buffer.alloc(0),
	})),
});

const audio = host({
	open,
	act(app: ReturnType<typeof open>, action: Action) {
		if (action.op === "restart") {
			Object.assign(app, open());
			return;
		}
		const bytes = Buffer.from(action.bytes);
		app.input = Buffer.concat([app.input, bytes]);
		for (const stream of app.streams) {
			stream.output = Buffer.concat([
				stream.output,
				Buffer.from(stream.resample(bytes.toString("base64")), "base64"),
			]);
		}
	},
	observe(app) {
		return app.streams.map((stream, index) => {
			const [input, output] = rates[index];
			return {
				actual: stream.output.toString("hex"),
				expected: Buffer.from(
					createPcm16Resampler(input, output)(app.input.toString("base64")),
					"base64",
				).toString("hex"),
			};
		});
	},
});

export default test<Action, undefined, { audio: typeof audio }>({
	id: "pcm16-chunk-boundaries",
	maxSteps: 10,
	hosts: { audio },
	choices: () => [
		choice<Action>({ op: "feed", bytes: [0xff] }),
		choice<Action>({ op: "feed", bytes: [0, 0x80, 0xff] }),
		choice<Action>({ op: "feed", bytes: [0xff, 0x7f, 0, 0, 1] }),
		choice<Action>({ op: "feed", bytes: [] }),
		choice<Action>({ op: "restart" }),
	],
	act: (w, action) => {
		w.hosts.audio.send(action);
	},
	check(w) {
		for (const [index, result] of w.snapshots.audio.entries()) {
			expect(result.actual, `chunk-independent-${rates[index][0]}`).toEqual(
				result.expected,
			);
		}
	},
});
