import * as React from "react";
import type { AttachableAssistantRun } from "@/lib/attachable-assistant-run";
import { awaitsDesktopLocalTools } from "@/lib/local-capability-run-state";
import { logError } from "@/lib/logger";
import type { Id } from "../../../../convex/_generated/dataModel";

export type ResumableActiveRun = Pick<
	AttachableAssistantRun,
	| "_id"
	| "localCapabilitySession"
	| "pendingLocalCapabilityToolCalls"
	| "producer"
	| "status"
>;

const resumeRunPromises = new Map<string, Promise<void>>();

export const useResumeActiveChatRun = ({
	activeRun,
	chatId,
	enabled = true,
	isRequestActive,
	resumeStream,
	workspaceId,
}: {
	activeRun: ResumableActiveRun | null | undefined;
	chatId: string;
	enabled?: boolean;
	// Read when resuming: the render that enabled it can predate a request the
	// chat started since, such as an automatic tool continuation.
	isRequestActive: () => boolean;
	resumeStream: () => Promise<void>;
	workspaceId: Id<"workspaces"> | null | undefined;
}) => {
	const resumedRunKeyRef = React.useRef<string | null>(null);

	React.useEffect(() => {
		let cancelled = false;
		const shouldResetResumeKey =
			!workspaceId ||
			!enabled ||
			activeRun?.status === "waiting_for_user" ||
			(activeRun != null && awaitsDesktopLocalTools(activeRun)) ||
			activeRun?.producer === "convex";

		if (shouldResetResumeKey || !activeRun) {
			if (shouldResetResumeKey) {
				resumedRunKeyRef.current = null;
			}
			return () => {
				cancelled = true;
			};
		}

		const runKey = `${workspaceId}:${chatId}:${activeRun._id}`;
		if (resumedRunKeyRef.current === runKey || resumeRunPromises.has(runKey)) {
			return () => {
				cancelled = true;
			};
		}

		// The run stays resumable; ending that request re-renders with it enabled.
		if (isRequestActive()) {
			return () => {
				cancelled = true;
			};
		}

		resumedRunKeyRef.current = runKey;
		const resumePromise = resumeStream()
			.catch((error: unknown) => {
				if (!cancelled && resumedRunKeyRef.current === runKey) {
					resumedRunKeyRef.current = null;
				}
				logError({
					event: "client.error",
					error: error,
					message: "Failed to resume active chat run",
				});
			})
			.finally(() => {
				if (resumeRunPromises.get(runKey) === resumePromise) {
					resumeRunPromises.delete(runKey);
				}
			});
		resumeRunPromises.set(runKey, resumePromise);

		return () => {
			cancelled = true;
		};
	}, [activeRun, chatId, enabled, isRequestActive, resumeStream, workspaceId]);
};
