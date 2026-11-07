import type { HostedHumanDecisionPendingDecision } from "@workspace/ai/hosted-human-decision";
import type { UIMessage } from "ai";
import * as React from "react";

type HumanDecisionKey = Pick<
	HostedHumanDecisionPendingDecision,
	"assistantMessageId" | "toolCallId" | "type"
>;

type HumanDecisionSubmission = {
	chatId: string;
	decision: HumanDecisionKey;
	// The transcript with the decision still pending, restored on failure.
	messages: UIMessage[];
};

const isSameDecision = (
	pending: HumanDecisionKey | null | undefined,
	decision: HumanDecisionKey,
) =>
	pending?.type === decision.type &&
	pending.assistantMessageId === decision.assistantMessageId &&
	pending.toolCallId === decision.toolCallId;

// Owns the one human decision (tool approval or question answer) a chat
// session is submitting, from its synchronous start until the run moves past
// that decision or its request fails. It fences a second submission of the
// same chat, and a failed continuation restores the transcript with the
// decision pending, so its card shows again instead of a local resolution the
// server never accepted.
export const useChatHumanDecisionSubmission = ({
	chatId,
	error,
	pendingDecision,
	setMessages,
}: {
	chatId: string;
	error: Error | undefined;
	// The run's durable pending decision.
	pendingDecision: HumanDecisionKey | null | undefined;
	setMessages: (messages: UIMessage[]) => void;
}) => {
	const submissionRef = React.useRef<HumanDecisionSubmission | null>(null);
	// Restore the pre-request transcript after an asynchronous transport failure.
	// This is rollback of caller-owned messages, not publication of hook state.
	React.useEffect(() => {
		const submission = submissionRef.current;
		if (!error || !submission) return;
		submissionRef.current = null;
		// eslint-disable-next-line react-doctor/no-pass-live-state-to-parent
		if (submission.chatId === chatId) setMessages(submission.messages);
	}, [chatId, error, setMessages]);
	React.useEffect(() => {
		const submission = submissionRef.current;
		if (!submission) return;
		if (
			submission.chatId === chatId &&
			isSameDecision(pendingDecision, submission.decision)
		)
			return;
		submissionRef.current = null;
	}, [chatId, pendingDecision]);

	// Returns null while another decision of this chat is still submitting.
	const begin = React.useCallback(
		({ decision, messages }: Omit<HumanDecisionSubmission, "chatId">) => {
			if (submissionRef.current?.chatId === chatId) return null;
			const submission: HumanDecisionSubmission = {
				chatId,
				decision: {
					assistantMessageId: decision.assistantMessageId,
					toolCallId: decision.toolCallId,
					type: decision.type,
				},
				messages,
			};
			submissionRef.current = submission;
			return {
				// The request ended before resolving anything locally.
				release: () => {
					if (submissionRef.current === submission)
						submissionRef.current = null;
				},
				// The request failed after resolving the decision locally.
				rollback: () => {
					if (submissionRef.current === submission)
						submissionRef.current = null;
					setMessages(submission.messages);
				},
			};
		},
		[chatId, setMessages],
	);
	return { begin };
};
