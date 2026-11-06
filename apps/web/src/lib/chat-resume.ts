import { writeHostedStreamResumeParams } from "@workspace/ai/hosted-chat-stream-resume";
import { getCachedConvexToken } from "@/lib/convex-token";
import type { ChatStreamConnectRequest } from "@/lib/resumable-chat-transport";
import { getChatStreamApiUrl } from "@/lib/runtime-config";

export const connectChatStream = async ({
	chatId,
	resumeFrom,
	signal,
	workspaceId,
}: ChatStreamConnectRequest & { workspaceId: string | null }) => {
	if (!workspaceId) {
		throw new Error("Cannot resume chat stream without a workspace.");
	}

	const convexToken = await getCachedConvexToken();
	if (!convexToken) {
		throw new Error("Cannot resume chat stream without authentication.");
	}

	const streamUrl = new URL(
		getChatStreamApiUrl(chatId),
		window.location.origin,
	);
	streamUrl.searchParams.set("workspaceId", workspaceId);
	if (resumeFrom) {
		writeHostedStreamResumeParams(streamUrl.searchParams, resumeFrom);
	}

	return globalThis.fetch(streamUrl, {
		method: "GET",
		headers: { Authorization: `Bearer ${convexToken}` },
		signal,
	});
};
