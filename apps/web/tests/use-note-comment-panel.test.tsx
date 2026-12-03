import { act, cleanup, renderHook } from "@testing-library/react";
import type { FunctionArgs } from "convex/server";
import type { PropsWithChildren } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import { getDesktopCommentsPanelPinnedStorageKey } from "../src/components/note/note-comments-panel-state";
import type { ThreadSummary } from "../src/components/note/note-comments-utils";
import { useNoteCommentPanel } from "../src/components/note/use-note-comment-panel";
import { ActiveWorkspaceContext } from "../src/hooks/active-workspace-context";

const source = vi.hoisted(() => ({
	threads: [] as ThreadSummary[],
	query: vi.fn(),
}));
vi.mock("convex/react", () => ({
	useQuery: (
		_query: typeof api.noteComments.listThreads,
		args: FunctionArgs<typeof api.noteComments.listThreads> | "skip",
	) => {
		source.query(args);
		return args === "skip"
			? undefined
			: source.threads.filter(
					(thread) =>
						args.view === "all" ||
						thread.isResolved === (args.view === "resolved"),
				);
	},
}));
const noteId = "note-1" as Id<"notes">;
const workspaceId = "workspace-1" as Id<"workspaces">;
const thread: ThreadSummary = {
	_id: "thread-1" as Id<"noteCommentThreads">,
	_creationTime: 1,
	ownerTokenIdentifier: "owner-1",
	workspaceId,
	noteId,
	createdByName: "Reviewer",
	excerpt: "Selected text",
	isResolved: false,
	isRead: true,
	commentCount: 1,
	replyAuthorNames: [],
	latestCommentPreview: "A comment",
	latestCommentIsReply: false,
	createdAt: 1,
	updatedAt: 1,
	lastCommentAt: 1,
};
function wrapper({ children }: PropsWithChildren) {
	return (
		<ActiveWorkspaceContext value={workspaceId}>
			{children}
		</ActiveWorkspaceContext>
	);
}
function render() {
	return renderHook(
		(props: { noteId: Id<"notes">; isMobile: boolean }) =>
			useNoteCommentPanel(props),
		{
			initialProps: { noteId, isMobile: false },
			wrapper,
		},
	);
}
beforeEach(() => {
	source.threads = [thread];
	source.query.mockClear();
	window.localStorage.clear();
	window.history.replaceState(null, "", "/");
});
afterEach(cleanup);

describe("note comment panel ownership", () => {
	it("subscribes only while open and clears selection when the server removes its thread", () => {
		const { result, rerender } = render();
		expect(source.query).toHaveBeenLastCalledWith("skip");
		act(() => result.current.handleCommentThreadClick(thread._id));
		expect(source.query).toHaveBeenLastCalledWith({
			workspaceId,
			noteId,
			view: "all",
		});
		expect(result.current.activeCommentThreadId).toBe(thread._id);
		source.threads = [];
		rerender({ noteId, isMobile: false });
		expect(result.current.activeCommentThreadId).toBeNull();
		act(() => result.current.handleCommentsOpenChange(false));
		expect(source.query).toHaveBeenLastCalledWith("skip");
	});
	it("keeps matching selections and clears an excluded selection when the view changes", () => {
		const { result } = render();
		act(() => result.current.handleCommentThreadClick(thread._id));
		act(() => result.current.setView("open"));
		expect(result.current.activeCommentThreadId).toBe(thread._id);
		act(() => result.current.setView("resolved"));
		expect(result.current.activeCommentThreadId).toBeNull();
		act(() => result.current.setView("all"));
		expect(result.current.activeCommentThreadId).toBeNull();
	});
	it("restores each note's pin preference without carrying selection across notes or viewports", () => {
		window.localStorage.setItem(
			getDesktopCommentsPanelPinnedStorageKey(noteId),
			"true",
		);
		const otherNote = "note-2" as Id<"notes">;
		const { result, rerender } = render();
		expect(result.current.commentsOpen).toBe(true);
		expect(result.current.commentsPinned).toBe(true);
		act(() => result.current.handleCommentThreadClick(thread._id));
		rerender({ noteId: otherNote, isMobile: false });
		expect(result.current.commentsOpen).toBe(false);
		expect(result.current.activeCommentThreadId).toBeNull();
		expect(result.current.commentsPinned).toBe(false);
		rerender({ noteId, isMobile: false });
		expect(result.current.commentsOpen).toBe(true);
		expect(result.current.activeCommentThreadId).toBeNull();
		rerender({ noteId, isMobile: true });
		expect(result.current.commentsOpen).toBe(false);
		expect(result.current.commentsPinned).toBe(true);
	});
	it("switches from a filtered thread into a new comment selection and clears it on dismissal", () => {
		const { result } = render();
		act(() => result.current.handleCommentThreadClick(thread._id));
		act(() => result.current.setView("open"));
		const selection = { from: 1, to: 8, text: "Selected" };
		act(() => result.current.handleOpenCommentComposer(selection));
		expect(result.current.pendingCommentSelection).toEqual(selection);
		expect(result.current.activeCommentThreadId).toBeNull();
		expect(result.current.view).toBe("all");
		act(() => result.current.handleCommentsOpenChange(false));
		expect(result.current.pendingCommentSelection).toBeNull();
	});
	it("keeps thread and composer selection exclusive without clearing the other mode on an unrelated dismissal", () => {
		const { result } = render();
		act(() => result.current.handleCommentThreadClick(thread._id));
		act(() => result.current.handlePendingSelectionChange(null));
		expect(result.current.activeCommentThreadId).toBe(thread._id);
		expect(result.current.pendingCommentSelection).toBeNull();

		const selection = { from: 1, to: 8, text: "Selected" };
		act(() => result.current.handlePendingSelectionChange(selection));
		expect(result.current.activeCommentThreadId).toBeNull();
		act(() => result.current.handleActiveThreadIdChange(null));
		expect(result.current.pendingCommentSelection).toEqual(selection);

		act(() => result.current.handleActiveThreadIdChange(thread._id));
		expect(result.current.activeCommentThreadId).toBe(thread._id);
		expect(result.current.pendingCommentSelection).toBeNull();
	});
	it("toggles a pinned desktop panel and reopens without a stale selection or changed filter", () => {
		window.localStorage.setItem(
			getDesktopCommentsPanelPinnedStorageKey(noteId),
			"true",
		);
		const { result } = render();
		act(() => result.current.handleCommentThreadClick(thread._id));
		act(() => result.current.setView("open"));
		act(() => result.current.handleOpenComments());
		expect(result.current.commentsOpen).toBe(false);
		expect(result.current.activeCommentThreadId).toBeNull();
		act(() => result.current.handleOpenComments());
		expect(result.current.commentsOpen).toBe(true);
		expect(result.current.activeCommentThreadId).toBeNull();
		expect(result.current.view).toBe("open");
	});
	it("opens a deep link immediately and follows browser navigation for the current note", () => {
		window.history.replaceState(
			null,
			"",
			`/?noteId=${noteId}&commentThreadId=${thread._id}`,
		);
		const other = { ...thread, _id: "thread-2" as Id<"noteCommentThreads"> };
		source.threads = [thread, other];
		const { result } = render();
		expect(result.current.commentsOpen).toBe(true);
		expect(result.current.activeCommentThreadId).toBe(thread._id);
		act(() => {
			window.history.pushState(
				null,
				"",
				`/?noteId=${noteId}&commentThreadId=${other._id}`,
			);
			window.dispatchEvent(new PopStateEvent("popstate"));
		});
		expect(result.current.activeCommentThreadId).toBe(other._id);
		act(() => {
			window.history.pushState(
				null,
				"",
				"/?noteId=another-note&commentThreadId=another-thread",
			);
			window.dispatchEvent(new PopStateEvent("popstate"));
		});
		expect(result.current.activeCommentThreadId).toBe(other._id);
	});
});
