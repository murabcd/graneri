import type { Doc } from "../../../convex/_generated/dataModel";
import type { ChatLatencyLogger } from "./chat-latency-logger.mjs";
import type {
	HostedActiveStreamSession,
	HostedSteerAcceptance,
} from "./hosted-chat-active-stream.mjs";
import type { toHostedStoredMessage } from "./hosted-chat-runtime.mjs";

export type HostedAssistantRunStopReason = "user_requested" | "cleanup_failed";

export type HostedStoppedSteeredGenerationBoundary<
	QueuedMessageId extends string = string,
> = {
	assistantMessages: ReturnType<typeof toHostedStoredMessage>[];
	orderedMessageIds: string[];
	steerAcceptances: HostedSteerAcceptance<QueuedMessageId>[];
};

export declare const stopHostedAssistantRun: <
	WorkspaceId extends string,
	RunId extends string,
	QueuedMessageId extends string,
>(args: {
	activeStreamSessions: ReadonlyMap<
		string,
		HostedActiveStreamSession<RunId, QueuedMessageId>
	>;
	chatId: string;
	finishStoppedAssistantRun: (args: {
		workspaceId: WorkspaceId;
		chatId: string;
		runId: RunId;
		assistantMessageId: string;
		steeredGenerationBoundary?: HostedStoppedSteeredGenerationBoundary<QueuedMessageId>;
	}) => Promise<unknown>;
	logLatency: ChatLatencyLogger;
	requestStopAssistantRun: (args: {
		runId: RunId;
		assistantMessageId: string;
		stopReason: HostedAssistantRunStopReason;
	}) => Promise<unknown>;
	run: {
		_id: RunId;
		assistantMessageId: string;
		status: Doc<"assistantRuns">["status"];
	};
	stopReason: HostedAssistantRunStopReason;
	workspaceId: WorkspaceId;
}) => Promise<void>;
