import { useQuery } from "convex/react";
import * as React from "react";
import { useDesktopPanelPin } from "@/components/layout/use-desktop-panel-pin";
import { useActiveWorkspaceId } from "@/hooks/active-workspace-context";
import { useSeededFormState } from "@/hooks/use-seeded-form-state";
import { api } from "../../../../../convex/_generated/api";
import type { Id } from "../../../../../convex/_generated/dataModel";
import {
	getDesktopCommentsPanelPinnedStorageKey,
	readDesktopCommentsPanelPinnedState,
} from "./note-comments-panel-state";
import type { ThreadView } from "./note-comments-utils";
import { OPEN_NOTE_COMMENTS_EVENT } from "./note-page-events";

export type PendingNoteCommentSelection = {
	from: number;
	to: number;
	text: string;
};

type NotePageCommentPanelState = {
	view: ThreadView;
	commentsOpen: boolean;
	selection:
		| { kind: "thread"; threadId: Id<"noteCommentThreads"> }
		| { kind: "compose"; range: PendingNoteCommentSelection }
		| null;
};

const setPanelOpen = (
	state: NotePageCommentPanelState,
	commentsOpen: boolean,
): NotePageCommentPanelState => ({
	...state,
	commentsOpen,
	selection: commentsOpen ? state.selection : null,
});

const readRequestedThread = (noteId: Id<"notes"> | null) => {
	const params = new URLSearchParams(window.location.search);
	const threadId = params.get("commentThreadId")?.trim();
	return noteId && params.get("noteId")?.trim() === String(noteId) && threadId
		? (threadId as Id<"noteCommentThreads">)
		: null;
};

export function useNoteCommentPanel({
	isMobile,
	noteId,
	onCommentsOpenChange,
}: {
	isMobile: boolean;
	noteId: Id<"notes"> | null;
	onCommentsOpenChange?: (opener: (() => void) | null) => void;
}) {
	const workspaceId = useActiveWorkspaceId();
	const { isPinned: commentsPinned, togglePinned } = useDesktopPanelPin({
		storageKey: getDesktopCommentsPanelPinnedStorageKey(noteId),
	});
	const baseline = React.useMemo<NotePageCommentPanelState>(() => {
		const threadId = readRequestedThread(noteId);
		return {
			view: "all",
			commentsOpen:
				!!threadId ||
				(!isMobile && readDesktopCommentsPanelPinnedState(noteId)),
			selection: threadId ? { kind: "thread", threadId } : null,
		};
	}, [isMobile, noteId]);
	const { form: commentPanelState, setForm: setCommentPanelState } =
		useSeededFormState({
			identity: `${noteId ?? "draft"}:${isMobile}`,
			baseline,
		});
	const { view, commentsOpen, selection } = commentPanelState;
	const selectedThreadId =
		selection?.kind === "thread" ? selection.threadId : null;
	const pendingCommentSelection =
		selection?.kind === "compose" ? selection.range : null;

	const threads = useQuery(
		api.noteComments.listThreads,
		commentsOpen && workspaceId && noteId
			? { workspaceId, noteId, view }
			: "skip",
	);
	// Selection is meaningful only while its thread exists in the subscribed view.
	const activeCommentThreadId =
		threads === undefined ||
		threads.some((thread) => thread._id === selectedThreadId)
			? selectedThreadId
			: null;
	const setView = React.useCallback(
		(nextView: ThreadView) => {
			const selected = threads?.find(
				(thread) => thread._id === selectedThreadId,
			);
			setCommentPanelState((current) => ({
				...current,
				view: nextView,
				selection:
					selected &&
					nextView !== "all" &&
					selected.isResolved !== (nextView === "resolved")
						? null
						: current.selection,
			}));
		},
		[selectedThreadId, setCommentPanelState, threads],
	);

	const handleOpenComments = React.useCallback(() => {
		const shouldToggle = !isMobile && commentsPinned;
		setCommentPanelState((current) =>
			setPanelOpen(current, shouldToggle ? !current.commentsOpen : true),
		);
	}, [commentsPinned, isMobile, setCommentPanelState]);

	const handleCommentsOpenChange = React.useCallback(
		(nextOpen: boolean) => {
			setCommentPanelState((current) => setPanelOpen(current, nextOpen));
		},
		[setCommentPanelState],
	);

	const handleCommentThreadClick = React.useCallback(
		(threadId: string) => {
			setCommentPanelState({
				view: "all",
				commentsOpen: true,
				selection: {
					kind: "thread",
					threadId: threadId as Id<"noteCommentThreads">,
				},
			});
		},
		[setCommentPanelState],
	);

	const handleActiveThreadIdChange = React.useCallback(
		(threadId: Id<"noteCommentThreads"> | null) => {
			setCommentPanelState((current) => ({
				...current,
				view: threadId ? "all" : current.view,
				selection: threadId
					? { kind: "thread", threadId }
					: current.selection?.kind === "compose"
						? current.selection
						: null,
			}));
		},
		[setCommentPanelState],
	);

	const handlePendingSelectionChange = React.useCallback(
		(range: PendingNoteCommentSelection | null) => {
			setCommentPanelState((current) => ({
				...current,
				view: range ? "all" : current.view,
				selection: range
					? { kind: "compose", range }
					: current.selection?.kind === "thread"
						? current.selection
						: null,
			}));
		},
		[setCommentPanelState],
	);

	const handleOpenCommentComposer = React.useCallback(
		(range: PendingNoteCommentSelection) => {
			setCommentPanelState({
				view: "all",
				commentsOpen: true,
				selection: { kind: "compose", range },
			});
		},
		[setCommentPanelState],
	);

	React.useEffect(() => {
		if (!noteId) {
			return;
		}

		const handleOpenCommentsRequest = () => {
			handleOpenComments();
		};

		window.addEventListener(
			OPEN_NOTE_COMMENTS_EVENT,
			handleOpenCommentsRequest,
		);

		return () => {
			window.removeEventListener(
				OPEN_NOTE_COMMENTS_EVENT,
				handleOpenCommentsRequest,
			);
		};
	}, [handleOpenComments, noteId]);

	React.useEffect(() => {
		if (!noteId) {
			onCommentsOpenChange?.(null);
			return;
		}

		// The app shell owns the comments button; the page must publish its current opener.
		onCommentsOpenChange?.(handleOpenComments);

		return () => {
			onCommentsOpenChange?.(null);
		};
	}, [handleOpenComments, noteId, onCommentsOpenChange]);

	React.useEffect(() => {
		const handlePopState = () => {
			const threadId = readRequestedThread(noteId);
			if (threadId) handleCommentThreadClick(threadId);
		};
		window.addEventListener("popstate", handlePopState);
		return () => window.removeEventListener("popstate", handlePopState);
	}, [handleCommentThreadClick, noteId]);

	return {
		activeCommentThreadId,
		commentsOpen,
		handleActiveThreadIdChange,
		handleCommentThreadClick,
		handleCommentsOpenChange,
		handleOpenCommentComposer,
		handleOpenComments,
		handlePendingSelectionChange,
		pendingCommentSelection,
		commentsPinned,
		togglePinned,
		threads,
		view,
		setView,
	};
}
