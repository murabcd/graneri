import type { Chat } from "@ai-sdk/react";
import type { UIMessage } from "ai";
import * as React from "react";
import { createChatUserMessage } from "@/lib/chat-message-state";
import { toDurableUserMessageInput } from "@/lib/chat-queue";
import type {
	KeepUnsentChatTurn,
	SendChatTurn,
	SubmitChatTurnResult,
} from "@/lib/chat-submit-session";
import { ChatSendUnconfirmedError } from "@/lib/resumable-chat-transport";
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
	) => Promise<void>;
	rollbackOptimisticMessage: (messageId: string) => void;
	workspaceId: Id<"workspaces"> | null;
}) => {
	const scope = workspaceId
		? getUnconfirmedChatSubmissionScope({ chatId, workspaceId })
		: null;
	const submissions = useUnconfirmedChatSubmissions(scope);
	// Stored submissions whose send is still in flight in this tab. They are
	// pending, not unconfirmed: no error or Retry until their send settles.
	const [inFlightIds, setInFlightIds] = React.useState<ReadonlySet<string>>(
		() => new Set(),
	);
	const sendInFlight = React.useCallback(
		async (messageId: string, send: () => Promise<void>) => {
			setInFlightIds((ids) => new Set(ids).add(messageId));
			try {
				await send();
			} finally {
				setInFlightIds((ids) => {
					const next = new Set(ids);
					next.delete(messageId);
					return next;
				});
			}
		},
		[],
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

	// Stores a turn under its own id; false when it has no id or chat scope.
	const save = React.useCallback(
		(...[message, options]: Parameters<SendChatTurn>) => {
			if (!scope || !message.messageId) return false;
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
			return true;
		},
		[scope],
	);

	// A turn Stop interrupted before it was sent, with nothing to wait behind:
	// stored unsent, it is shown with Retry like a send without a receipt.
	const keepUnsent = React.useCallback<KeepUnsentChatTurn>(
		(message, options) => {
			save(message, options);
		},
		[save],
	);

	// Wraps a direct send: stored before dispatch, cleared once accepted, kept
	// when no receipt arrived.
	const trackSubmission = React.useCallback(
		(send: SendChatTurn): SendChatTurn =>
			async (message, options) => {
				const { messageId } = message;
				if (!scope || !messageId || !save(message, options)) {
					return send(message, options);
				}
				try {
					await sendInFlight(messageId, async () => {
						await send(message, options);
					});
				} catch (error) {
					if (!(error instanceof ChatSendUnconfirmedError)) {
						clearUnconfirmedChatSubmission(scope, messageId);
					}
					throw error;
				}
				clearUnconfirmedChatSubmission(scope, messageId);
			},
		[save, scope, sendInFlight],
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
					!inFlightIds.has(submission.input.messageId) &&
					!savedIds.has(submission.input.messageId),
			),
		[inFlightIds, savedIds, submissions],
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
			const ids = batch.map((submission) => submission.input.messageId);
			setInFlightIds((current) => new Set([...current, ...ids]));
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
			setInFlightIds((current) => {
				const next = new Set(current);
				for (const id of ids) next.delete(id);
				return next;
			});
			resubmittingRef.current = false;
			const failure = outcomes.find((outcome) => outcome.status === "rejected");
			if (failure) throw failure.reason;
		},
		[resendMessage, scope, trackSubmission, unconfirmedSubmissions],
	);

	return {
		discard,
		keepUnsent,
		messages,
		resubmitAll,
		submissions,
		trackSubmission,
		unconfirmedSubmissions,
	};
};
