import { getMatchingPendingHostedHumanDecision } from "@workspace/ai/hosted-human-decision";
import type { UIMessage } from "ai";
import { useQuery } from "convex/react";
import * as React from "react";
import type { AttachableAssistantRun } from "@/lib/attachable-assistant-run";
import { appendLocalOptimisticChatMessages } from "@/lib/chat-message-state";
import {
	mergeRendererChatSessionMessages,
	resolveActiveAssistantMessageId,
} from "@/lib/renderer-chat-session";
import { api } from "../../../../convex/_generated/api";

export const useRendererChatPresentation = ({
	activeRun,
	controllerMessages,
	localOptimisticMessages,
	persistedMessages,
	pendingQueuedMessages,
}: {
	activeRun: AttachableAssistantRun | null;
	controllerMessages: UIMessage[];
	localOptimisticMessages: UIMessage[];
	persistedMessages: UIMessage[];
	pendingQueuedMessages: ReadonlyMap<string, UIMessage>;
}) => {
	const runPlan = useQuery(
		api.assistantRunActivity.getActivePlan,
		activeRun ? { runId: activeRun._id } : "skip",
	);
	const activeAssistantMessageId = React.useMemo(
		() =>
			resolveActiveAssistantMessageId({
				activeRun,
				controllerMessages,
				persistedMessages,
			}),
		[activeRun, controllerMessages, persistedMessages],
	);
	const mergedMessages = React.useMemo(
		() =>
			mergeRendererChatSessionMessages({
				activeAssistantMessageId,
				controllerMessages,
				activeRun,
				persistedMessages,
			}),
		[
			controllerMessages,
			persistedMessages,
			activeAssistantMessageId,
			activeRun,
		],
	);
	const displayMessages = React.useMemo(
		() =>
			appendLocalOptimisticChatMessages({
				displayMessages: mergedMessages,
				localOptimisticMessages: [
					...pendingQueuedMessages.values(),
					...localOptimisticMessages,
				],
				resolvedMessages: persistedMessages,
			}),
		[
			localOptimisticMessages,
			mergedMessages,
			persistedMessages,
			pendingQueuedMessages,
		],
	);
	const pendingHumanDecision = React.useMemo(
		() =>
			getMatchingPendingHostedHumanDecision({
				messages: displayMessages,
				pendingDecision: activeRun?.pendingDecision,
			}),
		[displayMessages, activeRun?.pendingDecision],
	);
	const localMessageIds = React.useMemo(
		() =>
			new Set([
				...controllerMessages.map((message) => message.id),
				...localOptimisticMessages.map((message) => message.id),
			]),
		[controllerMessages, localOptimisticMessages],
	);
	const streamingMessageIds = React.useMemo(
		() =>
			new Set(
				activeRun?.status === "running" && activeAssistantMessageId
					? [activeAssistantMessageId]
					: [],
			),
		[activeRun?.status, activeAssistantMessageId],
	);

	return {
		activeAssistantMessageId,
		displayMessages,
		localMessageIds,
		pendingHumanDecision,
		runPlan: activeRun ? (runPlan ?? null) : null,
		streamingMessageIds,
	};
};
