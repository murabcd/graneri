import { useConvex } from "convex/react";
import * as React from "react";
import type { AttachableAssistantRunQueryResult } from "@/lib/attachable-assistant-run";
import {
	type ChatStreamReconnectProgress,
	ChatStreamUnavailableError,
} from "@/lib/resumable-chat-transport";

// How long a reply cut off from its live stream may take to arrive through
// sync before the wait ends.
export const CHAT_PERSISTED_REPLY_WAIT_MS = 10 * 60_000;

const DELIVERY_TIMEOUT_ERROR = new Error(
	"Message delivery timed out. Please try again.",
);

const getServerConnectedSnapshot = () => true;

// Below an active reply: live-stream retry progress ("Reconnecting 3/12"), or
// a plain "Reconnecting…" while sync is down or the client only waits for the
// persisted result after the live stream could not be reattached.
export type ChatReconnectState =
	| { kind: "stream"; progress: ChatStreamReconnectProgress }
	| { kind: "connection" }
	| null;

// What the reader sees while a reply is cut off from the client.
export function useChatReplyDelivery({
	activeRun,
	clearError,
	error,
	hasActiveReply,
	progress,
	usesSyncStream,
}: {
	activeRun: AttachableAssistantRunQueryResult;
	clearError: () => void;
	error: Error | undefined;
	hasActiveReply: boolean;
	progress: ChatStreamReconnectProgress | null;
	usesSyncStream: boolean;
}) {
	const convex = useConvex();
	// Subscribe to the connection boolean only, so unrelated sync traffic does
	// not rerender every chat.
	const connection = React.useMemo(
		() => ({
			subscribe: (onChange: () => void) =>
				convex.subscribeToConnectionState(onChange),
			getSnapshot: () => convex.connectionState().isWebSocketConnected,
		}),
		[convex],
	);
	const isSyncConnected = React.useSyncExternalStore(
		connection.subscribe,
		connection.getSnapshot,
		getServerConnectedSnapshot,
	);

	const isStreamUnavailable = error instanceof ChatStreamUnavailableError;
	const isWaitingForPersistedReply = isStreamUnavailable && Boolean(activeRun);
	const [hasTimedOut, setHasTimedOut] = React.useState(false);
	React.useEffect(() => {
		setHasTimedOut(false);
		if (!isWaitingForPersistedReply) return;
		const timer = setTimeout(
			() => setHasTimedOut(true),
			CHAT_PERSISTED_REPLY_WAIT_MS,
		);
		return () => clearTimeout(timer);
	}, [isWaitingForPersistedReply]);
	// Once the run ends, its persisted reply or run error replaces the stream
	// failure.
	React.useEffect(() => {
		if (isStreamUnavailable && activeRun === null) clearError();
	}, [activeRun, clearError, isStreamUnavailable]);

	const displayedError = isStreamUnavailable
		? hasTimedOut
			? DELIVERY_TIMEOUT_ERROR
			: undefined
		: error;
	const reconnectState: ChatReconnectState = displayedError
		? null
		: hasActiveReply && progress
			? { kind: "stream", progress }
			: isWaitingForPersistedReply ||
					(hasActiveReply && usesSyncStream && !isSyncConnected)
				? { kind: "connection" }
				: null;

	return { error: displayedError, reconnectState };
}
