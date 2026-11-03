import { Button } from "@workspace/ui/components/button";
import {
	Empty,
	EmptyContent,
	EmptyDescription,
	EmptyHeader,
	EmptyMedia,
	EmptyTitle,
} from "@workspace/ui/components/empty";
import { Skeleton } from "@workspace/ui/components/skeleton";
import { Spinner } from "@workspace/ui/components/spinner";
import {
	REFERENCE_SHEET_ROW,
	REFERENCE_SHEET_ROW_GROUP,
} from "@workspace/ui/lib/reference-sheet-styles";
import { cn } from "cn";
import { usePaginatedQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { AlertCircle, MessageCircle } from "lucide-react";
import * as React from "react";
import { logError } from "@/lib/logger";
import { api } from "../../../../../convex/_generated/api";
import type { AutomationListItem } from "./automation-types";

const PAGE_SIZE = 10;
const relativeTimeFormatter = new Intl.RelativeTimeFormat(undefined, {
	numeric: "auto",
	style: "narrow",
});
function formatChatAge(timestamp: number) {
	const seconds = Math.max(0, (Date.now() - timestamp) / 1000);
	const [divisor, unit] =
		seconds < 3600
			? ([60, "minute"] as const)
			: seconds < 86400
				? ([3600, "hour"] as const)
				: ([86400, "day"] as const);
	return relativeTimeFormatter.format(-Math.floor(seconds / divisor), unit);
}

type AutomationRun = FunctionReturnType<
	typeof api.automationRuns.listForAutomation
>["page"][number];
type AutomationChat = NonNullable<AutomationRun["chat"]>;

/** One row per available chat, newest run first; any running run marks it generating. */
function groupRunsByChat(runs: AutomationRun[]) {
	const chats = new Map<
		AutomationRun["chatId"],
		{ chat: AutomationChat; isGenerating: boolean }
	>();
	for (const run of runs) {
		const isGenerating = run.status === "running";
		if (run.chat && (isGenerating || !chats.has(run.chatId))) {
			chats.set(run.chatId, { chat: run.chat, isGenerating });
		}
	}
	return chats;
}

type AutomationChatsProps = {
	automationId: AutomationListItem["id"];
	onOpenChat: (chatId: string) => void;
};

function AutomationChatList({
	automationId,
	onOpenChat,
}: AutomationChatsProps) {
	const history = usePaginatedQuery(
		api.automationRuns.listForAutomation,
		{ automationId },
		{ initialNumItems: PAGE_SIZE },
	);
	if (history.status === "LoadingFirstPage") {
		return (
			<div role="status" aria-label="Loading automation chats">
				<Skeleton className="my-2 h-4 w-3/4" />
			</div>
		);
	}

	const chats = groupRunsByChat(history.results);
	const canLoadMore =
		history.status === "CanLoadMore" || history.status === "LoadingMore";
	return (
		<div className={REFERENCE_SHEET_ROW_GROUP}>
			{chats.size > 0 ? (
				<ul className={REFERENCE_SHEET_ROW_GROUP}>
					{Array.from(chats, ([chatId, { chat, isGenerating }]) => (
						<li key={chatId}>
							<button
								type="button"
								onClick={() => onOpenChat(chatId)}
								className={cn(
									REFERENCE_SHEET_ROW,
									"w-full min-w-0 cursor-pointer px-2 text-left outline-hidden hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring",
								)}
							>
								{isGenerating ? (
									<Spinner
										aria-label="Generating"
										className="shrink-0 text-muted-foreground motion-reduce:animate-none"
									/>
								) : (
									<MessageCircle
										aria-hidden="true"
										className="size-4 shrink-0 text-muted-foreground"
									/>
								)}
								<span className="min-w-0 flex-1 truncate" title={chat.title}>
									{chat.title}
								</span>
								<time
									className="shrink-0 text-xs text-muted-foreground"
									dateTime={new Date(chat.updatedAt).toISOString()}
								>
									{formatChatAge(chat.updatedAt)}
								</time>
							</button>
						</li>
					))}
				</ul>
			) : (
				<p className="text-sm text-muted-foreground">
					{canLoadMore ? "No chats in these runs" : "No chats yet"}
				</p>
			)}
			{canLoadMore ? (
				<Button
					variant="ghost"
					disabled={history.status === "LoadingMore"}
					onClick={() => history.loadMore(PAGE_SIZE)}
				>
					{history.status === "LoadingMore" ? "Loading" : "Load more"}
				</Button>
			) : null}
		</div>
	);
}

export class AutomationChats extends React.Component<
	AutomationChatsProps,
	{ failed: boolean }
> {
	state = { failed: false };
	static getDerivedStateFromError() {
		return { failed: true };
	}
	componentDidCatch(error: Error) {
		logError({
			event: "client.error",
			error,
			message: "Failed to load automation chats",
		});
	}
	render() {
		if (this.state.failed)
			return (
				<Empty role="alert">
					<EmptyHeader>
						<EmptyMedia variant="icon">
							<AlertCircle />
						</EmptyMedia>
						<EmptyTitle>Couldn’t load automation chats</EmptyTitle>
						<EmptyDescription>Try loading the chats again.</EmptyDescription>
					</EmptyHeader>
					<EmptyContent>
						<Button
							variant="outline"
							onClick={() => this.setState({ failed: false })}
						>
							Try again
						</Button>
					</EmptyContent>
				</Empty>
			);
		return <AutomationChatList {...this.props} />;
	}
}
