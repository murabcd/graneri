export const hostedChatSteerAcceptedHeader = "X-Graneri-Steer-Accepted";
export const hostedChatReplayAcceptedHeader = "X-Graneri-Replay-Accepted";
export const hostedChatSteerTurnIdHeader = "X-Graneri-Turn-Id";
export const hostedChatSteerQueuedMessageIdHeader =
	"X-Graneri-Queued-Message-Id";
export const hostedChatReplayQueuedMessageIdHeader =
	"X-Graneri-Replay-Queued-Message-Id";
// The run an accepted turn belongs to, so a client can stop exactly that run.
export const hostedChatAssistantRunIdHeader = "X-Graneri-Assistant-Run-Id";
// Response headers a cross-origin renderer must be allowed to read.
export const hostedChatResponseHeaders = [
	"Retry-After",
	hostedChatAssistantRunIdHeader,
	hostedChatReplayAcceptedHeader,
	hostedChatReplayQueuedMessageIdHeader,
	hostedChatSteerAcceptedHeader,
	hostedChatSteerQueuedMessageIdHeader,
	hostedChatSteerTurnIdHeader,
];

export const getHostedChatSteerAcceptanceHeaders = ({
	queuedMessageId,
	turnId,
}) => ({
	[hostedChatSteerAcceptedHeader]: "true",
	[hostedChatSteerTurnIdHeader]: turnId,
	[hostedChatSteerQueuedMessageIdHeader]: queuedMessageId,
});

export const getHostedChatReplayAcceptanceHeaders = ({ queuedMessageId }) => ({
	[hostedChatReplayAcceptedHeader]: "true",
	[hostedChatReplayQueuedMessageIdHeader]: queuedMessageId,
});
