import type { DynamicToolUIPart } from "ai";
import { describe, expect, it } from "vitest";
import { toToolPartLike } from "@/components/ai-elements/tools/tool-part-like";

describe("AI SDK tool part adapter", () => {
	it("keeps the native parsed JSON payload", () => {
		const part: DynamicToolUIPart = {
			input: { query: "notes" },
			output: { success: true },
			state: "output-available",
			toolCallId: "call-1",
			toolName: "search_notes",
			type: "dynamic-tool",
		};

		expect(toToolPartLike(part)).toMatchObject({
			input: { query: "notes" },
			output: { success: true },
			toolCallId: "call-1",
			toolName: "search_notes",
		});
	});

	it("does not reinterpret a string payload as legacy JSON", () => {
		const part: DynamicToolUIPart = {
			input: '{"query":"notes"}',
			state: "input-available",
			toolCallId: "call-2",
			toolName: "search_notes",
			type: "dynamic-tool",
		};

		expect(toToolPartLike(part).input).toBe('{"query":"notes"}');
	});
});
