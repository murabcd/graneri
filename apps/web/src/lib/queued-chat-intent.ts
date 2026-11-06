import type { UIMessage } from "ai";
import type { FunctionReturnType } from "convex/server";
import { fromQueuedUserMessage } from "@/lib/chat-queue";
import type { ChatRequestContext } from "@/lib/chat-request-preparation";
import type { api } from "../../../../convex/_generated/api";
import type { Id } from "../../../../convex/_generated/dataModel";

type QueuedMessage = FunctionReturnType<
	typeof api.assistantQueuedMessages.listQueuedForChat
>[number];
type AutomaticallyReplayableQueuedMessage = Extract<
	QueuedMessage,
	{ status: "queued" }
>;
export type QueuedChatSendMessage = (
	message: UIMessage,
	options: { body: ChatRequestContext },
) => Promise<unknown>;

type PrepareQueuedIntentArgs = {
	queuedMessage: QueuedMessage;
	resolveConvexToken: () => Promise<string | null>;
};

type PrepareQueuedReplayIntentArgs =
	| (PrepareQueuedIntentArgs & {
			origin: "manual";
	  })
	| (Omit<PrepareQueuedIntentArgs, "queuedMessage"> & {
			origin: "automatic";
			queuedMessage: AutomaticallyReplayableQueuedMessage;
	  });

export const prepareQueuedReplayIntent = async ({
	origin,
	queuedMessage,
	resolveConvexToken,
}: PrepareQueuedReplayIntentArgs) => {
	const prepared = await fromQueuedUserMessage({
		queuedMessage,
		resolveConvexToken,
	});
	return {
		...prepared,
		body: {
			...prepared.body,
			replayQueuedMessageOrigin: origin,
		},
	};
};

export const prepareQueuedSteerIntent = async ({
	activeRunId,
	queuedMessage,
	resolveConvexToken,
}: PrepareQueuedIntentArgs & {
	activeRunId: Id<"assistantRuns"> | string;
}) => {
	const preparedQueuedMessage = await prepareQueuedReplayIntent({
		origin: "manual",
		queuedMessage,
		resolveConvexToken,
	});
	const {
		replayQueuedMessageId: _replayQueuedMessageId,
		replayQueuedMessageOrigin: _replayQueuedMessageOrigin,
		replayQueuedMessageStatus: _replayQueuedMessageStatus,
		...queuedBody
	} = preparedQueuedMessage.body;

	return {
		body: {
			...queuedBody,
			continueRunId: activeRunId,
			steerQueuedMessageId: queuedMessage._id,
		},
		message: preparedQueuedMessage.message,
	};
};
