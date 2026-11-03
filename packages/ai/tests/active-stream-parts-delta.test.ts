import { describe, expect, it } from "vitest";
import {
	applyActiveStreamPartsTextAppend,
	diffActiveStreamParts,
	getAppendableActiveStreamPartIndex,
} from "../src/active-stream-parts-delta.mjs";

const text = (value: string, state = "streaming") => ({
	type: "text",
	text: value,
	state,
});
const tool = {
	type: "tool-search",
	toolCallId: "tool-1",
	state: "input-available",
	input: { query: "graneri" },
};

describe("active stream parts delta", () => {
	it("sends only the suffix when the last text part grows", () => {
		expect(
			diffActiveStreamParts([tool, text("Hel")], [tool, text("Hello")]),
		).toEqual({ kind: "append", index: 1, delta: "lo" });
		expect(diffActiveStreamParts([text("Hi")], [text("Hi")])).toEqual({
			kind: "unchanged",
		});
	});

	it("treats every other change as a structural replacement", () => {
		const cases: Array<[unknown[] | null, unknown[]]> = [
			[null, [text("Hi")]],
			[[text("Hi")], [text("Hi", "done")]],
			[[text("Hello")], [text("Help")]],
			[[text("Hi")], [text("Hi"), text("")]],
			[
				[{ ...tool, state: "input-streaming" }, text("a")],
				[tool, text("ab")],
			],
			[
				[text("Hi"), tool],
				[text("Hi!"), tool],
			],
		];
		for (const [previous, next] of cases) {
			expect(diffActiveStreamParts(previous, next)).toEqual({
				kind: "replace",
			});
		}
	});

	it("rebuilds the producer's exact parts from snapshots and appends", () => {
		const steps: unknown[][] = [
			[{ type: "reasoning", text: "", state: "streaming" }],
			[{ type: "reasoning", text: "Plan", state: "streaming" }],
			[{ type: "reasoning", text: "Plan it", state: "done" }],
			[{ type: "reasoning", text: "Plan it", state: "done" }, text("A")],
			[{ type: "reasoning", text: "Plan it", state: "done" }, text("A 🌳")],
			[
				{ type: "reasoning", text: "Plan it", state: "done" },
				text("A 🌳", "done"),
				tool,
				text(""),
			],
			[
				{ type: "reasoning", text: "Plan it", state: "done" },
				text("A 🌳", "done"),
				tool,
				text("B"),
			],
		];
		let persisted: unknown[] | null = null;
		let snapshot: unknown[] = [];
		let tail = "";
		let appendIndex: number | undefined;
		for (const parts of steps) {
			const diff = diffActiveStreamParts(persisted, parts);
			if (diff.kind === "replace") {
				snapshot = structuredClone(parts);
				tail = "";
				appendIndex = getAppendableActiveStreamPartIndex(snapshot);
			} else if (diff.kind === "append") {
				expect(diff.index).toBe(appendIndex);
				tail += diff.delta;
			}
			persisted = parts;
			expect(
				appendIndex === undefined
					? snapshot
					: applyActiveStreamPartsTextAppend(snapshot, appendIndex, tail),
			).toEqual(parts);
		}
	});

	it("refuses to append onto a part that cannot hold text", () => {
		expect(() =>
			applyActiveStreamPartsTextAppend([text("a"), tool], 0, "b"),
		).toThrow("non-text part");
	});
});
