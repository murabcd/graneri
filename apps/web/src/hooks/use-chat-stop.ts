import * as React from "react";
import { ChatStopFence } from "@/lib/chat-request-coordinator";
import type { Id } from "../../../../convex/_generated/dataModel";

/**
 * Stop owns the requests present at the click; later sends are independent.
 * Turns not sent yet are not discarded: they learn which runs Stop stopped.
 */
export const useChatStop = ({
	activeRunId,
	cancelPreparedRequests,
	captureLocalStop,
	stopExternalRun,
	stopRequests,
}: {
	activeRunId: Id<"assistantRuns"> | null;
	cancelPreparedRequests: (fence: ChatStopFence) => void;
	captureLocalStop: () => () => void;
	stopExternalRun?: () => Promise<boolean>;
	stopRequests: (
		activeRunId: Id<"assistantRuns"> | null,
	) => Promise<readonly Id<"assistantRuns">[]>;
}) => {
	return React.useCallback(async () => {
		const stopLocalStream = captureLocalStop();
		// Capture dispatched requests before waiting on another stop operation.
		const stoppingRequests = stopRequests(activeRunId);
		cancelPreparedRequests(new ChatStopFence(stoppingRequests));
		try {
			const outcomes = await Promise.allSettled([
				stoppingRequests,
				stopExternalRun?.(),
			]);
			for (const outcome of outcomes) {
				if (outcome.status === "rejected") throw outcome.reason;
			}
		} finally {
			stopLocalStream();
		}
	}, [
		activeRunId,
		cancelPreparedRequests,
		captureLocalStop,
		stopExternalRun,
		stopRequests,
	]);
};
