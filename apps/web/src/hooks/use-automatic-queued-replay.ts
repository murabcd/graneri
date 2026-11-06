import type { FunctionReturnType } from "convex/server";
import * as React from "react";
import { getCachedConvexToken } from "@/lib/convex-token";
import { logError } from "@/lib/logger";
import type { QueuedChatSession } from "@/lib/queued-chat-session";
import type { api } from "../../../../convex/_generated/api";
import { useQueuedChatSession } from "./use-queued-chat-session";
import { useWorkspaceChatClient } from "./use-workspace-chat-client";

const startAutomaticQueuedReplay = (
	send: (
		signal: AbortSignal,
	) => Promise<Awaited<ReturnType<QueuedChatSession["send"]>>>,
) => {
	const controller = new AbortController();
	let retryTimer: ReturnType<typeof setTimeout> | undefined;
	let failures = 0;
	const dispatch = async () => {
		const result = await send(controller.signal);
		if (
			controller.signal.aborted ||
			result.status === "sent" ||
			result.status === "canceled"
		) {
			return;
		}
		if (result.status === "failed" && failures === 0) {
			logError({
				event: "client.error",
				error: result.error,
				message: "Automatic queued replay failed",
			});
		}
		failures += 1;
		retryTimer = setTimeout(
			() => {
				void dispatch();
			},
			Math.min(1000 * 2 ** (failures - 1), 30_000),
		);
	};
	void dispatch();
	return () => {
		controller.abort();
		clearTimeout(retryTimer);
	};
};

export const useAutomaticQueuedReplay = (
	head: NonNullable<
		FunctionReturnType<typeof api.assistantQueuedMessageDispatch.getHead>
	>,
	chatId: string,
) => {
	const { session } = useQueuedChatSession({
		scopeKey: `${head.workspaceId}:${chatId}`,
		activeRunId: null,
	});
	const { sendQueuedMessage, latestRequestBodyRef } = useWorkspaceChatClient({
		workspaceId: head.workspaceId,
		chatId,
		onQueuedAcceptance: session.accept,
	});
	React.useEffect(
		() =>
			startAutomaticQueuedReplay((signal) =>
				session.send(
					{ type: "replay", origin: "automatic", queuedMessage: head },
					{
						signal,
						hasMessageId: () => false,
						resolveConvexToken: getCachedConvexToken,
						setLatestRequestBody: (body) => {
							latestRequestBodyRef.current = body;
						},
						sendMessage: sendQueuedMessage,
					},
				),
			),
		[sendQueuedMessage, head, latestRequestBodyRef, session],
	);
};
