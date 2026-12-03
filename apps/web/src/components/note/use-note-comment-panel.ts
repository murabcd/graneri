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
import type { PendingNoteCommentSelection } from "./note-comments-sheet";
import type { ThreadView } from "./note-comments-utils";
import { OPEN_NOTE_COMMENTS_EVENT } from "./note-page-events";

type NotePageCommentPanelState = {
	view: ThreadView;
	commentsOpen: boolean;
	activeCommentThreadId: Id<"noteCommentThreads"> | null;
	pendingCommentSelection: PendingNoteCommentSelection | null;
};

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
			activeCommentThreadId: threadId,
			pendingCommentSelection: null,
		};
	}, [isMobile, noteId]);
	const { form: commentPanelState, setForm: setCommentPanelState } =
		useSeededFormState({
			identity: `${noteId ?? "draft"}:${isMobile}`,
			baseline,
		});
	const {
		view,
		commentsOpen,
		activeCommentThreadId: selectedThreadId,
		pendingCommentSelection,
	} = commentPanelState;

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
				activeCommentThreadId:
					selected &&
					nextView !== "all" &&
					selected.isResolved !== (nextView === "resolved")
						? null
						: current.activeCommentThreadId,
			}));
		},
		[selectedThreadId, setCommentPanelState, threads],
	);

	const handleOpenComments = React.useCallback(() => {
		setCommentPanelState((current) => {
			const shouldTogglePinnedDesktopComments = !isMobile && commentsPinned;

			if (shouldTogglePinnedDesktopComments) {
				return current.commentsOpen
					? {
							...current,
							commentsOpen: false,
							activeCommentThreadId: null,
							pendingCommentSelection: null,
						}
					: {
							...current,
							commentsOpen: true,
						};
			}

			return {
				...current,
				commentsOpen: true,
			};
		});
	}, [commentsPinned, isMobile, setCommentPanelState]);

	const handleCommentsOpenChange = React.useCallback(
		(nextOpen: boolean) => {
			setCommentPanelState((current) =>
				nextOpen
					? {
							...current,
							commentsOpen: true,
						}
					: {
							...current,
							commentsOpen: false,
							activeCommentThreadId: null,
							pendingCommentSelection: null,
						},
			);
		},
		[setCommentPanelState],
	);

	const handleCommentThreadClick = React.useCallback(
		(threadId: string) => {
			setCommentPanelState({
				view: "all",
				commentsOpen: true,
				activeCommentThreadId: threadId as Id<"noteCommentThreads">,
				pendingCommentSelection: null,
			});
		},
		[setCommentPanelState],
	);

	const handleActiveThreadIdChange = React.useCallback(
		(threadId: Id<"noteCommentThreads"> | null) => {
			// A selected thread and a pending new-comment selection are exclusive modes.
			setCommentPanelState((current) => ({
				...current,
				activeCommentThreadId: threadId,
				view: threadId ? "all" : current.view,
				pendingCommentSelection:
					threadId === null ? current.pendingCommentSelection : null,
			}));
		},
		[setCommentPanelState],
	);

	const handlePendingSelectionChange = React.useCallback(
		(selection: PendingNoteCommentSelection | null) => {
			setCommentPanelState((current) => ({
				...current,
				activeCommentThreadId:
					selection === null ? current.activeCommentThreadId : null,
				pendingCommentSelection: selection,
				view: selection ? "all" : current.view,
			}));
		},
		[setCommentPanelState],
	);

	const handleOpenCommentComposer = React.useCallback(
		(selection: PendingNoteCommentSelection) => {
			setCommentPanelState({
				view: "all",
				commentsOpen: true,
				activeCommentThreadId: null,
				pendingCommentSelection: selection,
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
