import type { Id } from "../../../../convex/_generated/dataModel";
import { getCachedConvexToken } from "./convex-token";
import { readHostedApiError } from "./hosted-api-error";
import { getHostedApiUrl } from "./runtime-config";

// Stops exactly `runId`. The server leaves any other run in the chat alone, so
// a stop that arrives after its run ended cannot stop a newer one.
export const stopChatRun = async ({
	chatId,
	fetchChatStop = fetch,
	runId,
	workspaceId,
}: {
	chatId: string;
	fetchChatStop?: typeof fetch;
	runId: Id<"assistantRuns">;
	workspaceId: Id<"workspaces">;
}) => {
	const convexToken = await getCachedConvexToken();
	if (!convexToken) {
		throw new Error("Cannot stop chat stream without a Convex token.");
	}

	const response = await fetchChatStop(getHostedApiUrl("chatStop"), {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({
			convexToken,
			id: chatId,
			runId,
			workspaceId,
		}),
	});

	if (!response.ok) {
		throw new Error(
			readHostedApiError(
				await response.text(),
				`Failed to stop chat stream (${response.status}).`,
			).message,
		);
	}
};
