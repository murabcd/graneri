import type { Chat } from "@ai-sdk/react";
import type { UIMessage } from "ai";
import * as React from "react";
import { createChatUserMessage } from "@/lib/chat-message-state";
import { toDurableUserMessageInput } from "@/lib/chat-queue";
import type { ChatSendOutcome } from "@/lib/chat-send";
import type {
	SendChatTurn,
	SubmitChatTurnResult,
} from "@/lib/chat-submit-session";
import {
	clearUnconfirmedChatSubmission,
	getUnconfirmedChatSubmissionScope,
	saveUnconfirmedChatSubmission,
	type UnconfirmedChatSubmission,
} from "@/lib/unconfirmed-chat-submissions";
import type { Id } from "../../../../convex/_generated/dataModel";
import { useUnconfirmedChatSubmissions } from "./use-unconfirmed-chat-submissions";

const toUserMessage = ({ input, message }: UnconfirmedChatSubmission) =>
	createChatUserMessage({
		files: message.files,
		id: input.messageId,
		metadata: message.metadata,
		text: message.text,
	});

// Submits one stored submission again as a turn, under its own id and
// request: `send` sends it. The turn aborts `holdBack` when it does not go
// through, which holds back the submissions after it.
export type ResubmitChatTurn = (
	submission: UnconfirmedChatSubmission,
	resubmission: { holdBack: AbortController; send: SendChatTurn },
) => Promise<SubmitChatTurnResult>;

// Keeps each direct submission durable from dispatch until its acceptance
// receipt or its saved message proves the server has it, so neither a failed
// send nor a reload during the send loses the input. Stored submissions are
// projected into the transcript and retried under their own id and request.
export const useUnconfirmedChatSubmissionOwner = ({
	chatId,
	persistedMessages,
	resendMessage,
	rollbackOptimisticMessage,
	workspaceId,
}: {
	chatId: string;
	persistedMessages: UIMessage[];
	resendMessage: (
		message: UIMessage,
		...args: Parameters<Chat<UIMessage>["sendMessage"]>
	) => Promise<ChatSendOutcome>;
	rollbackOptimisticMessage: (messageId: string) => void;
	workspaceId: Id<"workspaces"> | null;
}) => {
	const scope = workspaceId
		? getUnconfirmedChatSubmissionScope({ chatId, workspaceId })
		: null;
	const submissions = useUnconfirmedChatSubmissions(scope);
	// Stored submissions whose send is still in flight in this tab, counted by
	// holder: a send and the Retry batch around it each hold the id. They are
	// pending, not unconfirmed: no error or Retry until every holder settles.
	const [inFlightHolds, setInFlightHolds] = React.useState<
		ReadonlyMap<string, number>
	>(() => new Map());
	const holdInFlight = React.useCallback((ids: readonly string[]) => {
		setInFlightHolds((current) => {
			const next = new Map(current);
			for (const id of ids) next.set(id, (next.get(id) ?? 0) + 1);
			return next;
		});
		return () =>
			setInFlightHolds((current) => {
				const next = new Map(current);
				for (const id of ids) {
					const count = (next.get(id) ?? 0) - 1;
					if (count > 0) next.set(id, count);
					else next.delete(id);
				}
				return next;
			});
	}, []);
	const sendInFlight = React.useCallback(
		async (messageId: string, send: () => Promise<ChatSendOutcome>) => {
			const release = holdInFlight([messageId]);
			try {
				return await send();
			} finally {
				release();
			}
		},
		[holdInFlight],
	);
	const savedIds = React.useMemo(
		() => new Set(persistedMessages.map((message) => message.id)),
		[persistedMessages],
	);

	// A saved message proves the server has it.
	React.useEffect(() => {
		if (!scope) return;
		for (const submission of submissions) {
			if (savedIds.has(submission.input.messageId)) {
				clearUnconfirmedChatSubmission(scope, submission.input.messageId);
			}
		}
	}, [savedIds, scope, submissions]);

	const messages = React.useMemo(
		() =>
			submissions
				.filter((submission) => !savedIds.has(submission.input.messageId))
				.map(toUserMessage),
		[savedIds, submissions],
	);

	// Stores a turn under its own id. A turn Stop interrupted before it was
	// sent, with nothing to wait behind, is kept this way too: stored unsent,
	// it is shown with Retry like a send without a receipt.
	const keepUnsent = React.useCallback(
		(...[message, options]: Parameters<SendChatTurn>) => {
			if (!scope) return;
			saveUnconfirmedChatSubmission(
				scope,
				toDurableUserMessageInput({
					files: message.files,
					messageId: message.messageId,
					metadata: message.metadata,
					requestBody: options.body,
					text: message.text,
				}),
			);
		},
		[scope],
	);

	// Wraps a direct send: stored before dispatch, cleared once accepted or
	// when the send throws, kept when no receipt arrived.
	const trackSubmission = React.useCallback(
		(send: SendChatTurn): SendChatTurn =>
			async (message, options) => {
				if (!scope) return send(message, options);
				const { messageId } = message;
				keepUnsent(message, options);
				let outcome: ChatSendOutcome;
				try {
					outcome = await sendInFlight(messageId, () => send(message, options));
				} catch (error) {
					clearUnconfirmedChatSubmission(scope, messageId);
					throw error;
				}
				if (outcome === "accepted") {
					clearUnconfirmedChatSubmission(scope, messageId);
				}
				return outcome;
			},
		[keepUnsent, scope, sendInFlight],
	);

	// Discards an unconfirmed message that was never saved; false when the
	// message is not one.
	const discard = React.useCallback(
		(messageId: string) => {
			if (
				!scope ||
				!submissions.some(
					(submission) => submission.input.messageId === messageId,
				)
			) {
				return false;
			}
			clearUnconfirmedChatSubmission(scope, messageId);
			rollbackOptimisticMessage(messageId);
			return true;
		},
		[rollbackOptimisticMessage, scope, submissions],
	);

	const unconfirmedSubmissions = React.useMemo(
		() =>
			submissions.filter(
				(submission) =>
					!inFlightHolds.has(submission.input.messageId) &&
					!savedIds.has(submission.input.messageId),
			),
		[inFlightHolds, savedIds, submissions],
	);

	// Retry sends every unconfirmed submission again, oldest first, each as a
	// turn through the caller's admission: the first is sent and the rest
	// queue behind it, where Stop can pause them. One that does not go through
	// holds back those after it, so none is ever sent ahead of an earlier one.
	// Until the whole batch settles they count as in flight, so a second Retry
	// cannot repeat them; a failure is reported after that.
	const resubmittingRef = React.useRef(false);
	const resubmitAll = React.useCallback(
		async (submit: ResubmitChatTurn) => {
			const batch = unconfirmedSubmissions;
			if (!scope || batch.length === 0 || resubmittingRef.current) return;
			resubmittingRef.current = true;
			const release = holdInFlight(
				batch.map((submission) => submission.input.messageId),
			);
			const holdBack = new AbortController();
			const outcomes = await Promise.allSettled(
				batch.map(async (submission) => {
					const result = await submit(submission, {
						holdBack,
						send: trackSubmission((message, options) =>
							resendMessage(toUserMessage(submission), message, options),
						),
					});
					// The queue owns a queued submission from here.
					if (result.status === "queued") {
						clearUnconfirmedChatSubmission(scope, submission.input.messageId);
					}
				}),
			);
			release();
			resubmittingRef.current = false;
			const failure = outcomes.find((outcome) => outcome.status === "rejected");
			if (failure) throw failure.reason;
		},
		[
			holdInFlight,
			resendMessage,
			scope,
			trackSubmission,
			unconfirmedSubmissions,
		],
	);

	return {
		discard,
		keepUnsent,
		messages,
		resubmitAll,
		trackSubmission,
		unconfirmedSubmissions,
	};
};
