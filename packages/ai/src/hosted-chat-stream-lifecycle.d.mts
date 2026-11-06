import type { ToolLoopAgent, ToolSet, UIMessage } from "ai";
import type {
	HostedActiveStreamSession,
	HostedSteerGenerationBoundary,
} from "./hosted-chat-active-stream.mjs";
import type { HostedAssistantRunTerminalization } from "./hosted-chat-run-finalizer.mjs";

type LogLatencyDetails = Record<
	string,
	boolean | null | number | string | undefined
>;

type StreamLatencyTracker<Chunk extends { type: string }> = {
	getFinishDetails: () => LogLatencyDetails;
	wrapStream: (stream: ReadableStream<Chunk>) => ReadableStream<Chunk>;
};

type FinalizedToolSet = {
	hasTools: boolean;
};

export declare const selectHostedSteerBoundaryCommit: <
	QueuedMessageId extends string,
>(args: {
	boundary: HostedSteerGenerationBoundary<QueuedMessageId>;
	status: HostedAssistantRunTerminalization["status"] | "aborted";
}) => {
	commits: boolean;
	consumed: HostedSteerGenerationBoundary<QueuedMessageId>["consumed"];
	pending: UIMessage[];
	startsReplacement: boolean;
	steerAcceptances: HostedSteerGenerationBoundary<QueuedMessageId>["steerAcceptances"];
};

export declare const projectHostedSteeredGenerationBoundary: (args: {
	consumed: ReadonlyArray<{
		input: readonly UIMessage[];
		stepNumber: number;
	}>;
	continuesGeneration: boolean;
	pending: readonly UIMessage[];
	responseMessage: UIMessage;
}) => {
	completedAssistantMessages: UIMessage[];
	liveAssistantMessage: UIMessage | null;
	orderedMessageIds: string[];
	transcript: UIMessage[];
};

export declare const createHostedChatRunResponseStream: <
	AssistantRunId extends string,
	Chunk extends { type: string },
>(args: {
	activeStreamSession: HostedActiveStreamSession;
	agent: ToolLoopAgent<never, ToolSet, never>;
	assistantMessageId: string;
	assistantRunId: AssistantRunId;
	chatMessages: UIMessage[];
	createUiStream?: (args: {
		agent: ToolLoopAgent<never, ToolSet, never>;
		uiMessages: UIMessage[];
		abortSignal: AbortSignal;
		originalMessages: UIMessage[];
		generateMessageId: () => string;
		sendReasoning: true;
		sendSources: true;
		onEnd: (args: { isAborted: boolean; responseMessage: UIMessage }) => void;
		onError: () => string;
	}) => Promise<ReadableStream<Chunk>>;
	failAssistantRun: (args: {
		runId: AssistantRunId;
		assistantMessageId: string;
		errorText: string;
	}) => Promise<unknown>;
	finalizeAssistantRun: (
		terminalization: HostedAssistantRunTerminalization,
	) => Promise<void>;
	finalizedToolSet: FinalizedToolSet;
	instructions: string;
	logLatency: (stage: string, details?: LogLatencyDetails) => void;
	onStreamCreateError?: (error: unknown) => Promise<void> | void;
	streamLatencyTracker: StreamLatencyTracker<Chunk>;
}) => Promise<
	| {
			ok: true;
			responseStream: ReadableStream<Chunk>;
	  }
	| {
			ok: false;
			error: unknown;
			terminalizationError: unknown | null;
	  }
>;
