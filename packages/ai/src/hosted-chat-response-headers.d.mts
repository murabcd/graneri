export declare const hostedChatSteerAcceptedHeader: "X-Graneri-Steer-Accepted";
export declare const hostedChatReplayAcceptedHeader: "X-Graneri-Replay-Accepted";
export declare const hostedChatSteerTurnIdHeader: "X-Graneri-Turn-Id";
export declare const hostedChatSteerQueuedMessageIdHeader: "X-Graneri-Queued-Message-Id";
export declare const hostedChatReplayQueuedMessageIdHeader: "X-Graneri-Replay-Queued-Message-Id";
export declare const hostedChatAssistantRunIdHeader: "X-Graneri-Assistant-Run-Id";
export declare const hostedChatResponseHeaders: readonly string[];
export declare const getHostedChatSteerAcceptanceHeaders: (args: {
	queuedMessageId: string;
	turnId: string;
}) => Record<string, string>;
export declare const getHostedChatReplayAcceptanceHeaders: (args: {
	queuedMessageId: string;
}) => Record<string, string>;
