import { Button } from "@workspace/ui/components/button";
import {
	Collapsible,
	CollapsibleContent,
	CollapsibleTrigger,
} from "@workspace/ui/components/collapsible";
import {
	Empty,
	EmptyContent,
	EmptyDescription,
	EmptyHeader,
	EmptyMedia,
	EmptyTitle,
} from "@workspace/ui/components/empty";
import { Skeleton } from "@workspace/ui/components/skeleton";
import {
	REFERENCE_SHEET_ROW,
	REFERENCE_SHEET_ROW_GROUP,
} from "@workspace/ui/lib/reference-sheet-styles";
import { cn } from "cn";
import { usePaginatedQuery, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import {
	AlertCircle,
	ArrowUpRight,
	Ban,
	CheckCircle2,
	CircleX,
	LoaderCircle,
} from "lucide-react";
import * as React from "react";
import { MarkdownStreamEntry } from "@/components/chat/markdown-stream-entry";
import { logError } from "@/lib/logger";
import { api } from "../../../../../convex/_generated/api";
import type { Id } from "../../../../../convex/_generated/dataModel";
import type { AutomationListItem } from "./automation-types";

const PAGE_SIZE = 10;
type AutomationRun = FunctionReturnType<
	typeof api.automationRuns.listForAutomation
>["page"][number];
const RUN_STATUS_LABELS = {
	running: "Running now",
	completed: "Run completed",
	stopped: "Run stopped",
	failed: "Run failed",
	skipped: "Run skipped",
} satisfies Record<AutomationRun["status"], string>;
const RUN_STATUS_ICONS = {
	running: LoaderCircle,
	completed: CheckCircle2,
	stopped: Ban,
	failed: CircleX,
	skipped: Ban,
} satisfies Record<AutomationRun["status"], typeof CheckCircle2>;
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

export function AutomationResults({
	automation,
	projectName,
	onOpenChat,
}: {
	automation: AutomationListItem;
	projectName: string;
	onOpenChat: (chatId: string) => void;
}) {
	const history = usePaginatedQuery(
		api.automationRuns.listForAutomation,
		{ automationId: automation.id },
		{ initialNumItems: PAGE_SIZE },
	);
	const [expandedRunId, setExpandedRunId] =
		React.useState<Id<"automationRuns"> | null>(null);
	const formatter = React.useMemo(
		() =>
			new Intl.DateTimeFormat(undefined, {
				dateStyle: "medium",
				timeStyle: "short",
				timeZone: automation.schedule.timezone,
			}),
		[automation.schedule.timezone],
	);
	return (
		<div className={REFERENCE_SHEET_ROW_GROUP}>
			{history.status === "LoadingFirstPage" ? (
				<ResultsLoading />
			) : history.results.length === 0 ? (
				<p className="text-sm text-muted-foreground">No previous runs</p>
			) : (
				history.results.map((run) => {
					const Icon = RUN_STATUS_ICONS[run.status];
					return (
						<Collapsible
							key={run.id}
							open={expandedRunId === run.id}
							onOpenChange={(open) => setExpandedRunId(open ? run.id : null)}
						>
							<CollapsibleTrigger asChild>
								<button
									type="button"
									aria-label={`${RUN_STATUS_LABELS[run.status]}: ${run.title}, ${formatter.format(run.startedAt)}`}
									className={cn(
										REFERENCE_SHEET_ROW,
										"w-full min-w-0 text-left outline-hidden hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring",
									)}
								>
									<Icon
										aria-hidden="true"
										className="size-4 shrink-0 text-muted-foreground"
									/>
									<span
										className="min-w-0 flex-1 truncate text-sm"
										title={run.title}
									>
										{run.title}
									</span>
									{automation.projectId !== null ? (
										<span className="max-w-20 truncate text-sm text-muted-foreground">
											{projectName}
										</span>
									) : null}
									<time
										className="shrink-0 text-xs text-muted-foreground"
										title={formatter.format(run.startedAt)}
										dateTime={new Date(run.startedAt).toISOString()}
									>
										{formatRunAge(run.startedAt)}
									</time>
								</button>
							</CollapsibleTrigger>
							<CollapsibleContent className="py-3">
								{expandedRunId === run.id ? (
									<AutomationRunResult
										run={run}
										formatter={formatter}
										onOpenChat={onOpenChat}
									/>
								) : null}
							</CollapsibleContent>
						</Collapsible>
					);
				})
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

function AutomationRunResult({
	run,
	formatter,
	onOpenChat,
}: {
	run: AutomationRun;
	formatter: Intl.DateTimeFormat;
	onOpenChat: (chatId: string) => void;
}) {
	const result = useQuery(api.automationRuns.getResult, { runId: run.id });
	const resultText =
		result?.resultText?.trim() || result?.resultSummary?.trim();
	return (
		<div className="flex min-w-0 flex-col gap-3">
			<div className="flex items-center justify-between gap-3 text-sm text-muted-foreground">
				<time dateTime={new Date(run.startedAt).toISOString()}>
					{formatter.format(run.startedAt)}
				</time>
			</div>
			{result === undefined ? (
				<ResultsLoading />
			) : result === null ? (
				<p className="text-sm text-muted-foreground" role="status">
					This run is no longer available.
				</p>
			) : (
				<>
					{resultText ? (
						<MarkdownStreamEntry mode="static" isAnimating={false}>
							{resultText}
						</MarkdownStreamEntry>
					) : (
						<p className="text-sm text-muted-foreground" role="status">
							{result.status === "completed"
								? "No update from this run"
								: RUN_STATUS_LABELS[result.status]}
						</p>
					)}
					{result.status === "failed" && resultText ? (
						<p className="text-sm text-destructive" role="status">
							Run failed
						</p>
					) : null}
					{result.error ? (
						<p className="whitespace-pre-wrap break-words text-sm text-muted-foreground">
							{result.error}
						</p>
					) : null}
					{result.chatAvailable ? (
						<Button
							variant="ghost"
							size="sm"
							className="self-start"
							onClick={() => onOpenChat(result.chatId)}
						>
							Open chat
							<ArrowUpRight data-icon="inline-end" />
						</Button>
					) : null}
				</>
			)}
		</div>
	);
}

function ResultsLoading() {
	return (
		<div
			className="flex flex-col gap-3"
			role="status"
			aria-label="Loading task results"
		>
			<Skeleton className="h-4 w-24" />
			<Skeleton className="h-4 w-full" />
			<Skeleton className="h-4 w-3/4" />
		</div>
	);
}

export class AutomationResultsBoundary extends React.Component<
	{ children: React.ReactNode },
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
			message: "Failed to load automation results",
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
						<EmptyTitle>Couldn’t load task results</EmptyTitle>
						<EmptyDescription>Try loading the results again.</EmptyDescription>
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
		return this.props.children;
	}
}
