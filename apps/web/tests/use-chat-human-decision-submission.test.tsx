import { renderHook } from "@testing-library/react";
import type { UIMessage } from "ai";
import { describe, expect, it } from "vitest";
import { useChatHumanDecisionSubmission } from "../src/hooks/use-chat-human-decision-submission";

const approval = {
	assistantMessageId: "assistant-1",
	toolCallId: "call-1",
	type: "tool_approval" as const,
};
const pendingApprovalMessages: UIMessage[] = [
	{
		id: "assistant-1",
		role: "assistant",
		parts: [
			{
				type: "tool-runCommand",
				toolCallId: "call-1",
				state: "approval-requested",
				input: {},
				approval: { id: "approval-1" },
			},
		],
	},
];
const input = { decision: approval, messages: pendingApprovalMessages };
const render = () =>
	renderHook(
		(props: { chatId: string; pendingDecision: typeof approval | null }) =>
			useChatHumanDecisionSubmission(props),
		{ initialProps: { chatId: "chat-1", pendingDecision: approval } },
	);

describe("useChatHumanDecisionSubmission", () => {
	it("returns the pending transcript to its owner when continuation fails", () => {
		const { result } = render();
		expect(result.current.begin(input)).not.toBeNull();
		expect(result.current.rollback()).toBe(pendingApprovalMessages);
		expect(result.current.rollback()).toBeNull();
		expect(result.current.begin(input)).not.toBeNull();
	});
	it("fences a second submission until the run moves past the decision", () => {
		const { result, rerender } = render();
		result.current.begin(input);
		expect(result.current.begin(input)).toBeNull();
		rerender({ chatId: "chat-1", pendingDecision: null });
		expect(result.current.begin(input)).not.toBeNull();
	});
	it("does not return a rollback for a decision the server already accepted", () => {
		const { result, rerender } = render();
		const submission = result.current.begin(input);
		rerender({ chatId: "chat-1", pendingDecision: null });
		expect(result.current.rollback()).toBeNull();
		expect(submission?.rollback()).toBeNull();
	});
	it("does not let a stale request roll back a newer submission", () => {
		const { result } = render();
		const old = result.current.begin(input);
		old?.release();
		const current = result.current.begin(input);
		expect(old?.rollback()).toBeNull();
		expect(current?.rollback()).toBe(pendingApprovalMessages);
	});
	it("never restores another chat's pending transcript", () => {
		const { result, rerender } = render();
		const old = result.current.begin(input);
		rerender({ chatId: "chat-2", pendingDecision: approval });
		expect(result.current.rollback()).toBeNull();
		expect(old?.rollback()).toBeNull();
		expect(result.current.begin(input)).not.toBeNull();
	});
});
