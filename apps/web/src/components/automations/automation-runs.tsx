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
import { AlertCircle, Ban, CheckCircle2, CircleX } from "lucide-react";
import * as React from "react";
import { logError } from "@/lib/logger";
import { api } from "../../../../../convex/_generated/api";
import type { AutomationListItem } from "./automation-types";

const PAGE_SIZE = 25;

type AutomationRun = FunctionReturnType<
	typeof api.automationRuns.listForAutomation
>["page"][number];

const FINISHED_RUN_STATUS = {
	completed: { label: "Run completed", Icon: CheckCircle2 },
	failed: { label: "Run failed", Icon: CircleX },
	stopped: { label: "Run stopped", Icon: Ban },
	skipped: { label: "Run skipped", Icon: Ban },
} satisfies Record<
	Exclude<AutomationRun["status"], "running">,
	{ label: string; Icon: typeof CheckCircle2 }
>;

const relativeTimeFormatter = new Intl.RelativeTimeFormat(undefined, {
	numeric: "auto",
	style: "narrow",
});
function formatRunAge(timestamp: number) {
	const seconds = Math.max(0, (Date.now() - timestamp) / 1000);
	const [divisor, unit] =
		seconds < 3600
			? ([60, "minute"] as const)
			: seconds < 86400
				? ([3600, "hour"] as const)
				: ([86400, "day"] as const);
	return relativeTimeFormatter.format(-Math.floor(seconds / divisor), unit);
}

type AutomationRunsProps = {
	automationId: AutomationListItem["id"];
	onOpenChat: (chatId: string) => void;
};

function AutomationRunStatusIcon({
	status,
}: {
	status: AutomationRun["status"];
}) {
	if (status === "running") {
		return (
			<Spinner
				aria-label="Running now"
				className="shrink-0 text-muted-foreground motion-reduce:animate-none"
			/>
		);
	}
	const { label, Icon } = FINISHED_RUN_STATUS[status];
	return (
		<Icon
			role="img"
			aria-label={label}
			className="size-4 shrink-0 text-muted-foreground"
		/>
	);
}

function AutomationRunRow({
	run,
	onOpenChat,
}: {
	run: AutomationRun;
	onOpenChat: (chatId: string) => void;
}) {
	// A run whose chat was deleted or archived stays listed but cannot open.
	const isChatAvailable = run.chatTitle !== null;
	const title = run.chatTitle ?? run.title;
	return (
		<button
			type="button"
			disabled={!isChatAvailable}
			onClick={() => onOpenChat(run.chatId)}
			className={cn(
				REFERENCE_SHEET_ROW,
				"w-full min-w-0 px-2 text-left outline-hidden focus-visible:ring-2 focus-visible:ring-ring",
				isChatAvailable
					? "cursor-pointer hover:bg-accent"
					: "text-muted-foreground",
			)}
		>
			<AutomationRunStatusIcon status={run.status} />
			<span className="min-w-0 flex-1 truncate" title={title}>
				{title}
			</span>
			<time
				className="shrink-0 text-xs text-muted-foreground"
				dateTime={new Date(run.startedAt).toISOString()}
				title={new Date(run.startedAt).toLocaleString()}
			>
				{formatRunAge(run.startedAt)}
			</time>
		</button>
	);
}

function AutomationRunList({ automationId, onOpenChat }: AutomationRunsProps) {
	const history = usePaginatedQuery(
		api.automationRuns.listForAutomation,
		{ automationId },
		{ initialNumItems: PAGE_SIZE },
	);
	if (history.status === "LoadingFirstPage") {
		return (
			<div role="status" aria-label="Loading runs">
				<Skeleton className="my-2 h-4 w-3/4" />
			</div>
		);
	}

	return (
		<div className={REFERENCE_SHEET_ROW_GROUP}>
			{history.results.length > 0 ? (
				<ul className={REFERENCE_SHEET_ROW_GROUP}>
					{history.results.map((run) => (
						<li key={run.id}>
							<AutomationRunRow run={run} onOpenChat={onOpenChat} />
						</li>
					))}
				</ul>
			) : (
				<p className="text-sm text-muted-foreground">No runs yet</p>
			)}
			{history.status === "CanLoadMore" || history.status === "LoadingMore" ? (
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

export class AutomationRuns extends React.Component<
	AutomationRunsProps,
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
			message: "Failed to load automation runs",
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
						<EmptyTitle>Run history could not be loaded</EmptyTitle>
						<EmptyDescription>Try loading the runs again.</EmptyDescription>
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
		return <AutomationRunList {...this.props} />;
	}
}
