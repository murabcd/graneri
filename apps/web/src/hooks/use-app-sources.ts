import { useAction, useQuery } from "convex/react";
import * as React from "react";
import type { ChatAppSourceProvider } from "@/lib/chat-source-display";
import { logError } from "@/lib/logger";
import { api } from "../../../../convex/_generated/api";
import type { Id } from "../../../../convex/_generated/dataModel";

export type AppSource = {
	id: string;
	title: string;
	preview: string;
	provider: ChatAppSourceProvider;
};

type GoogleSourcesState = {
	sources: AppSource[];
	error: unknown;
	workspaceId: Id<"workspaces"> | null;
};

type GoogleSourcesAction =
	| {
			type: "loaded";
			sources: AppSource[];
			workspaceId: Id<"workspaces">;
	  }
	| {
			type: "failed";
			error: unknown;
			workspaceId: Id<"workspaces">;
	  };

const initialGoogleSourcesState: GoogleSourcesState = {
	sources: [],
	error: null,
	workspaceId: null,
};
const EMPTY_APP_SOURCES: AppSource[] = [];

const googleSourcesReducer = (
	_state: GoogleSourcesState,
	action: GoogleSourcesAction,
): GoogleSourcesState => {
	switch (action.type) {
		case "loaded":
			return {
				sources: action.sources,
				error: null,
				workspaceId: action.workspaceId,
			};
		case "failed":
			return {
				sources: [],
				error: action.error,
				workspaceId: action.workspaceId,
			};
	}
};

export type AppSourcesStatus = "loading" | "ready" | "failed";

/**
 * Connected app sources plus whether the list is complete. Google sources load
 * through a one-shot action; consumers that prune selections must wait for
 * `ready`, and a failed load degrades to the remaining sources instead of
 * throwing during render.
 */
export function useAppSourcesState(
	workspaceId: Id<"workspaces"> | null | undefined,
): { sources: AppSource[]; status: AppSourcesStatus } {
	const connectionSources = useQuery(
		api.appConnections.listSources,
		workspaceId ? { workspaceId } : "skip",
	);
	const listGoogleSources = useAction(api.googleTools.listAvailableSources);
	const [googleSourcesState, dispatchGoogleSources] = React.useReducer(
		googleSourcesReducer,
		initialGoogleSourcesState,
	);

	React.useEffect(() => {
		let cancelled = false;

		if (!workspaceId) {
			return () => {
				cancelled = true;
			};
		}

		void listGoogleSources({ workspaceId })
			.then((sources) => {
				if (!cancelled) {
					dispatchGoogleSources({ type: "loaded", sources, workspaceId });
				}
			})
			.catch((error: unknown) => {
				if (!cancelled) {
					logError({
						event: "client.error",
						error,
						message: "Failed to load Google app sources",
					});
					dispatchGoogleSources({ type: "failed", error, workspaceId });
				}
			});

		return () => {
			cancelled = true;
		};
	}, [listGoogleSources, workspaceId]);

	const googleSettled =
		Boolean(workspaceId) && googleSourcesState.workspaceId === workspaceId;
	const googleSources = googleSettled
		? googleSourcesState.sources
		: EMPTY_APP_SOURCES;

	const sources = React.useMemo(
		() => [...googleSources, ...(connectionSources ?? [])],
		[connectionSources, googleSources],
	);

	const status: AppSourcesStatus =
		!googleSettled || connectionSources === undefined
			? "loading"
			: googleSourcesState.error
				? "failed"
				: "ready";

	return { sources, status };
}

export function useAppSources(
	workspaceId: Id<"workspaces"> | null | undefined,
) {
	return useAppSourcesState(workspaceId).sources;
}
