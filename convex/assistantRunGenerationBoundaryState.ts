import {
	type ChatInterruptReason,
	encodeChatMessageWorkDuration,
} from "@workspace/ai/chat-message-metadata";
import type {
	StoredUiMessageRole,
	TrustedStoredUiMessageInput,
} from "@workspace/ai/ui-message-codec";
import { ConvexError, type Infer, v } from "convex/values";
import type { Doc } from "./_generated/dataModel";
import type { MutationCtx } from "./_generated/server";
import { appendAssistantRunEvent } from "./assistantRunEvents";
import { encodeInterruptedAssistantMetadata } from "./assistantRunInterruptedMessage";
import {
	cleanupAssistantRunSnapshots,
	transitionAssistantRun,
} from "./assistantRunStateMachine";
import {
	deleteAssistantRunSteerInputs,
	loadPendingAssistantRunSteerMessages,
} from "./assistantRunSteerInputState";
import { createAssistantRunStream } from "./assistantRunStreamState";
import { syncAssistantRunToolCalls } from "./chatToolCalls";

type GenerationBoundaryAssistantMessage = Omit<
	TrustedStoredUiMessageInput,
	"createdAt" | "role"
> & {
	createdAt: number;
	role: StoredUiMessageRole;
	text: string;
};

export const generationBoundaryAcceptanceValidator = v.object({
	queuedMessageId: v.id("assistantQueuedMessages"),
	claimVersion: v.number(),
	messageId: v.string(),
});

type GenerationBoundaryAcceptance = Infer<
	typeof generationBoundaryAcceptanceValidator
>;

type GenerationBoundaryMode =
	| {
			type: "continue";
			nextAssistantMessageId: string;
			completedAssistantMessages: GenerationBoundaryAssistantMessage[];
			activeAssistantMessage: GenerationBoundaryAssistantMessage | null;
	  }
	| {
			type: "interrupt";
			assistantMessages: GenerationBoundaryAssistantMessage[];
			interruptReason: ChatInterruptReason;
	  };

export const commitAssistantRunGenerationBoundary = async (
	ctx: MutationCtx,
	args: {
		run: Doc<"assistantRuns">;
		orderedMessageIds: string[];
		steerAcceptances: GenerationBoundaryAcceptance[];
		sequenceStart: number;
		mode: GenerationBoundaryMode;
		saveAssistantMessage: (
			message: GenerationBoundaryAssistantMessage,
		) => Promise<unknown>;
	},
) => {
	const pendingSteer = await loadPendingAssistantRunSteerMessages(ctx, {
		runId: args.run._id,
		assistantMessageId: args.run.assistantMessageId,
	});
	// A continuing generation commits the steer it consumed; input accepted
	// after its last step stays pending for the next generation. An interrupt
	// ends the run, so it must account for every accepted input.
	const committedInputs = args.steerAcceptances.map((acceptance) =>
		pendingSteer.inputs.find(
			(candidate) =>
				candidate.queuedMessageId === acceptance.queuedMessageId &&
				candidate.claimVersion === acceptance.claimVersion &&
				candidate.messageId === acceptance.messageId,
		),
	);
	const remainingInputs = pendingSteer.inputs.filter(
		(input) => !committedInputs.includes(input),
	);
	if (
		args.steerAcceptances.length === 0 ||
		committedInputs.some((input) => !input) ||
		new Set(committedInputs).size !== committedInputs.length ||
		(args.mode.type === "interrupt" && remainingInputs.length > 0)
	) {
		throw new ConvexError({
			code: "INVALID_ASSISTANT_GENERATION_BOUNDARY",
			message:
				args.mode.type === "continue"
					? "Assistant generation boundary acceptance is stale."
					: "Interrupted assistant generation acceptance is stale.",
		});
	}

	const steerMessagesById = new Map(
		pendingSteer.messages
			.filter((_, index) =>
				committedInputs.includes(pendingSteer.inputs[index]),
			)
			.map((message) => [message.messageId, message]),
	);
	const assistantMessages =
		args.mode.type === "continue"
			? [
					...args.mode.completedAssistantMessages,
					...(args.mode.activeAssistantMessage
						? [args.mode.activeAssistantMessage]
						: []),
				]
			: args.mode.assistantMessages;
	const assistantMessagesById = new Map(
		assistantMessages.map((message) => [message.id, message]),
	);
	const expectedMessageIds = new Set([
		...steerMessagesById.keys(),
		...assistantMessagesById.keys(),
	]);
	const activeAssistantMessage =
		args.mode.type === "continue" ? args.mode.activeAssistantMessage : null;
	if (
		expectedMessageIds.size !== args.orderedMessageIds.length ||
		args.orderedMessageIds.some(
			(messageId) => !expectedMessageIds.delete(messageId),
		) ||
		expectedMessageIds.size > 0 ||
		assistantMessages.some((message) => message.role !== "assistant") ||
		(args.mode.type === "continue" &&
			activeAssistantMessage !== null &&
			activeAssistantMessage.id !== args.mode.nextAssistantMessageId)
	) {
		throw new ConvexError({
			code: "INVALID_ASSISTANT_GENERATION_BOUNDARY",
			message:
				args.mode.type === "continue"
					? "Assistant generation boundary does not match accepted steering."
					: "Interrupted assistant generation boundary does not match accepted steering.",
		});
	}

	const interruptedAssistantMessageId =
		args.mode.type === "interrupt"
			? (args.orderedMessageIds
					.toReversed()
					.find((messageId) => assistantMessagesById.has(messageId)) ?? null)
			: null;
	for (let index = 0; index < args.orderedMessageIds.length; index += 1) {
		const messageId = args.orderedMessageIds[index];
		if (!messageId || messageId === activeAssistantMessage?.id) {
			continue;
		}
		const createdAt = args.sequenceStart + index;
		const steerMessage = steerMessagesById.get(messageId);
		if (steerMessage) {
			await ctx.db.patch(steerMessage._id, { createdAt });
			continue;
		}
		const assistantMessage = assistantMessagesById.get(messageId);
		if (!assistantMessage) {
			throw new ConvexError({
				code: "INVALID_ASSISTANT_GENERATION_BOUNDARY",
				message:
					args.mode.type === "continue"
						? "Assistant generation boundary message is unavailable."
						: "Interrupted assistant generation message is unavailable.",
			});
		}
		const interrupted = messageId === interruptedAssistantMessageId;
		const completedAt = Date.now();
		await args.saveAssistantMessage({
			...assistantMessage,
			createdAt,
			metadataJson:
				interrupted && args.mode.type === "interrupt"
					? encodeInterruptedAssistantMetadata({
							completedAt,
							interruptReason: args.mode.interruptReason,
							run: args.run,
						})
					: encodeChatMessageWorkDuration({
							metadataJson: assistantMessage.metadataJson,
							startedAt: args.run.startedAt,
							completedAt,
						}),
		});
		if (messageId !== args.run.assistantMessageId) {
			await appendAssistantRunEvent(ctx, args.run, {
				type: "assistant.message.started",
				assistantMessageId: messageId,
			});
		}
		await appendAssistantRunEvent(ctx, args.run, {
			type: interrupted ? "assistant.message.interrupted" : "message.completed",
			assistantMessageId: messageId,
		});
	}

	await deleteAssistantRunSteerInputs(
		ctx,
		committedInputs.filter((input) => input !== undefined),
	);
	await cleanupAssistantRunSnapshots(ctx, args.run._id);
	if (args.mode.type === "interrupt") {
		return null;
	}

	const { activeAssistantMessage: liveMessage, nextAssistantMessageId } =
		args.mode;
	await Promise.all(
		remainingInputs.map((input) =>
			ctx.db.patch(input._id, { assistantMessageId: nextAssistantMessageId }),
		),
	);
	const continuedRun = await transitionAssistantRun(ctx, args.run, {
		type: "start_assistant_message",
		assistantMessageId: nextAssistantMessageId,
	});
	await createAssistantRunStream(ctx, continuedRun, liveMessage ?? undefined);
	// The live message may still wait on tools, such as a desktop-local call
	// at a park; their records follow it into the new generation.
	if (liveMessage) {
		await syncAssistantRunToolCalls(ctx, continuedRun, liveMessage.partsJson);
	}
	return continuedRun;
};
