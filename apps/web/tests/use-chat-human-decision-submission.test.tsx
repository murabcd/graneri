import { renderHook } from "@testing-library/react";
import type { UIMessage } from "ai";
import { describe, expect, it, vi } from "vitest";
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

const render = () => {
	const setMessages = vi.fn<(messages: UIMessage[]) => void>();
	const hook = renderHook(
		(props: {
			error: Error | undefined;
			pendingDecision: typeof approval | null;
		}) =>
			useChatHumanDecisionSubmission({
				chatId: "chat-1",
				setMessages,
				...props,
			}),
		{ initialProps: { error: undefined, pendingDecision: approval } },
	);
	return { ...hook, setMessages };
};

describe("useChatHumanDecisionSubmission", () => {
	it("restores a pending approval when its continuation fails", () => {
		const { result, rerender, setMessages } = render();
		expect(
			result.current.begin({
				decision: approval,
				messages: pendingApprovalMessages,
			}),
		).not.toBeNull();
		rerender({ error: new Error("Failed to send"), pendingDecision: approval });
		expect(setMessages).toHaveBeenCalledWith(pendingApprovalMessages);
		// The restored decision can be submitted again.
		expect(
			result.current.begin({
				decision: approval,
				messages: pendingApprovalMessages,
			}),
		).not.toBeNull();
	});

	it("fences a second submission until the run moves past the decision", () => {
		const { result, rerender, setMessages } = render();
		result.current.begin({
			decision: approval,
			messages: pendingApprovalMessages,
		});
		expect(
			result.current.begin({
				decision: approval,
				messages: pendingApprovalMessages,
			}),
		).toBeNull();
		rerender({ error: undefined, pendingDecision: null });
		expect(
			result.current.begin({
				decision: approval,
				messages: pendingApprovalMessages,
			}),
		).not.toBeNull();
		expect(setMessages).not.toHaveBeenCalled();
	});

	it("does not restore a decision the server already accepted", () => {
		const { result, rerender, setMessages } = render();
		result.current.begin({
			decision: approval,
			messages: pendingApprovalMessages,
		});
		rerender({ error: undefined, pendingDecision: null });
		rerender({ error: new Error("stream broke"), pendingDecision: null });
		expect(setMessages).not.toHaveBeenCalled();
	});
});
