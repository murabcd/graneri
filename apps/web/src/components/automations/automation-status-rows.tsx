import { cn } from "cn";
import type * as React from "react";
import type { AutomationListItem } from "./automation-types";
import { formatAutomationRunTime } from "./automation-utils";

const STATUS_LABELS = {
	active: "Active",
	paused: "Paused",
	completed: "Completed",
} satisfies Record<AutomationListItem["status"], string>;

// Every surface that summarizes an automation renders these status rows.
export function getAutomationStatusRows(automation: AutomationListItem): Array<{
	label: string;
	value: React.ReactNode;
}> {
	const { timezone } = automation.schedule;
	return [
		{
			label: "Status",
			value: (
				<span className="inline-flex items-center gap-2">
					<span
						aria-hidden="true"
						className={cn(
							"size-2 rounded-full",
							automation.status === "active"
								? "bg-status-live"
								: "bg-muted-foreground",
						)}
					/>
					{STATUS_LABELS[automation.status]}
				</span>
			),
		},
		{
			label: "Next run",
			value:
				automation.nextRunAt === null
					? "Not scheduled"
					: formatAutomationRunTime(automation.nextRunAt, timezone),
		},
		{
			label: "Last ran",
			value:
				automation.lastRunAt === null
					? "Never"
					: formatAutomationRunTime(automation.lastRunAt, timezone),
		},
	];
}
