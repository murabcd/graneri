import type { OptimisticLocalStore, OptimisticUpdate } from "convex/browser";
import { useMutation } from "convex/react";
import type {
	FunctionArgs,
	FunctionReference,
	FunctionReturnType,
} from "convex/server";
import { useMemo } from "react";
import { api } from "../../../../../convex/_generated/api";

/**
 * Inbox read/archive mutations with optimistic updates on every cached
 * `inboxItems.list` query. The Convex local store is the single optimistic
 * store for the inbox sheet and the sidebar badge: it rolls back on failure and
 * reconciles with the server result automatically.
 */
type InboxListItem = FunctionReturnType<typeof api.inboxItems.list>[number];
type InboxListArgs = FunctionArgs<typeof api.inboxItems.list>;
type InboxView = NonNullable<InboxListArgs["view"]>;

const updateInboxLists = (
	localStore: OptimisticLocalStore,
	matches: (args: InboxListArgs) => boolean,
	update: (items: InboxListItem[], view: InboxView) => InboxListItem[],
) => {
	for (const { args, value } of localStore.getAllQueries(api.inboxItems.list)) {
		if (value === undefined || !matches(args)) {
			continue;
		}
		localStore.setQuery(
			api.inboxItems.list,
			args,
			update(value, args.view ?? "all"),
		);
	}
};

const markItemsRead = (
	items: InboxListItem[],
	view: InboxView,
	shouldMark: (item: InboxListItem) => boolean,
) => {
	const readAt = Date.now();
	return view === "unread"
		? items.filter((item) => !shouldMark(item))
		: items.map((item) =>
				!item.isRead && shouldMark(item)
					? { ...item, isRead: true, readAt }
					: item,
			);
};

const useOptimisticMutation = <Mutation extends FunctionReference<"mutation">>(
	mutation: Mutation,
	// Must be module-level so the returned mutation keeps a stable identity.
	optimisticUpdate: OptimisticUpdate<FunctionArgs<Mutation>>,
) => {
	const runMutation = useMutation(mutation);
	return useMemo(
		() => runMutation.withOptimisticUpdate(optimisticUpdate),
		[optimisticUpdate, runMutation],
	);
};

const markItemReadOptimistically: OptimisticUpdate<
	FunctionArgs<typeof api.inboxItems.markRead>
> = (localStore, { itemId }) => {
	updateInboxLists(
		localStore,
		() => true,
		(items, view) => markItemsRead(items, view, (item) => item._id === itemId),
	);
};

const markAllReadOptimistically: OptimisticUpdate<
	FunctionArgs<typeof api.inboxItems.markAllRead>
> = (localStore, { workspaceId }) => {
	updateInboxLists(
		localStore,
		(args) => args.workspaceId === workspaceId,
		(items, view) =>
			view === "archived" ? items : markItemsRead(items, view, () => true),
	);
};

const archiveReadOptimistically: OptimisticUpdate<
	FunctionArgs<typeof api.inboxItems.archiveRead>
> = (localStore, { workspaceId }) => {
	updateInboxLists(
		localStore,
		(args) => args.workspaceId === workspaceId && args.view !== "archived",
		(items) => items.filter((item) => !item.isRead),
	);
};

const clearArchivedOptimistically: OptimisticUpdate<
	FunctionArgs<typeof api.inboxItems.clearArchived>
> = (localStore, { workspaceId }) => {
	updateInboxLists(
		localStore,
		(args) => args.workspaceId === workspaceId && args.view === "archived",
		() => [],
	);
};

export const useMarkInboxItemRead = () =>
	useOptimisticMutation(api.inboxItems.markRead, markItemReadOptimistically);

export const useMarkAllInboxItemsRead = () =>
	useOptimisticMutation(api.inboxItems.markAllRead, markAllReadOptimistically);

export const useArchiveReadInboxItems = () =>
	useOptimisticMutation(api.inboxItems.archiveRead, archiveReadOptimistically);

export const useClearArchivedInboxItems = () =>
	useOptimisticMutation(
		api.inboxItems.clearArchived,
		clearArchivedOptimistically,
	);
