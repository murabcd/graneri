import {
	type ChatInterruptReason,
	encodeChatMessageWorkDuration,
} from "@workspace/ai/chat-message-metadata";
import {
	decodeStoredUiMessage,
	hasUiMessageContent,
} from "@workspace/ai/ui-message-codec";
import type { Doc } from "./_generated/dataModel";
import type { MutationCtx } from "./_generated/server";
import { appendAssistantRunEvent } from "./assistantRunEvents";
import {
	getActiveStreamRowForRun,
	hydrateActiveStream,
} from "./assistantRunStreamState";
import { normalizeChatPreview } from "./chatFormatting";
import { writeChatMessage } from "./chatMessagePersistence";

// A stop the reader asked for (or replaced with a new message) is not a
// failure; cleanup of a run whose producer disappeared is.
export const getStoppedRunInterruptReason = (
	run: Doc<"assistantRuns">,
): ChatInterruptReason =>
	run.stopReason === "cleanup_failed" ? "failed" : "stopped";

// The metadata of a reply cut off before it finished: why it ended and how
// long it worked.
export const encodeInterruptedAssistantMetadata = ({
	completedAt,
	interruptReason,
	run,
}: {
	completedAt: number;
	interruptReason: ChatInterruptReason;
	run: Doc<"assistantRuns">;
}) =>
	encodeChatMessageWorkDuration({
		metadataJson: JSON.stringify({ interruptReason }),
		startedAt: run.startedAt,
		completedAt,
	});

/** Snapshot promotion and its caller's terminal transition share one transaction. */
export const preserveInterruptedAssistantMessage = async (
	ctx: MutationCtx,
	run: Doc<"assistantRuns">,
	interruptReason: ChatInterruptReason,
) => {
	const streamRow = await getActiveStreamRowForRun(ctx, run._id);
	if (!streamRow || streamRow.assistantMessageId !== run.assistantMessageId)
		return;
	const existing = await ctx.db
		.query("chatMessages")
		.withIndex("by_chatId_and_messageId", (q) =>
			q.eq("chatId", run.chatId).eq("messageId", run.assistantMessageId),
		)
		.unique();
	// A committed final message is authoritative over an older active snapshot.
	if (existing) return;
	const stream = await hydrateActiveStream(ctx, streamRow);
	const message = await decodeStoredUiMessage({
		id: stream.assistantMessageId,
		role: "assistant",
		partsJson: stream.partsJson,
	});
	if (!stream.text.trim() && !hasUiMessageContent(message)) return;
	const now = Date.now();
	await writeChatMessage(ctx, {
		chatId: run.chatId,
		ownerTokenIdentifier: run.ownerTokenIdentifier,
		messageId: stream.assistantMessageId,
		role: "assistant",
		partsJson: JSON.stringify(message.parts),
		metadataJson: encodeInterruptedAssistantMetadata({
			completedAt: now,
			interruptReason,
			run,
		}),
		text: stream.text,
		createdAt: now,
	});
	await ctx.db.patch(run.chatId, {
		preview: normalizeChatPreview(stream.text),
		updatedAt: now,
		lastMessageAt: now,
	});
	await appendAssistantRunEvent(ctx, run, {
		type: "assistant.message.interrupted",
		assistantMessageId: stream.assistantMessageId,
	});
};
