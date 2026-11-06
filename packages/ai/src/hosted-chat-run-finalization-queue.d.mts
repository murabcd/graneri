import type { ChatLatencyLogger } from "./chat-latency-logger.mjs";
import type { HostedAssistantRunTerminalization } from "./hosted-chat-run-finalizer.mjs";

export type HostedAssistantRunFinalizationQueue = {
	flush: () => Promise<void>;
	flushAfterClientStream: () => Promise<void>;
	hasTerminalization: () => boolean;
	setTerminalization: (
		terminalization: HostedAssistantRunTerminalization,
	) => void;
};

export declare const createHostedAssistantRunFinalizationQueue: ({
	finalizeAssistantRun,
	logLatency,
	runId,
}: {
	finalizeAssistantRun: (
		terminalization: HostedAssistantRunTerminalization,
	) => Promise<void>;
	logLatency: ChatLatencyLogger;
	runId: string;
}) => HostedAssistantRunFinalizationQueue;
