import { getAutomationScheduleKind } from "@workspace/ai/automation-schedule";
import { SummarySection } from "@workspace/ui/components/summary-section";
import {
	REFERENCE_SHEET_ROW,
	REFERENCE_SHEET_ROW_GROUP,
} from "@workspace/ui/lib/reference-sheet-styles";
import { cn } from "cn";
import type * as React from "react";
import { findChatModel, findReasoningEffort } from "@/lib/ai/models";
import type { AutomationListItem } from "./automation-types";
import {
	formatAutomationRunTime,
	getAutomationScheduleKindLabel,
} from "./automation-utils";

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

export function AutomationSummaryFields({
	automation,
	projectName,
}: {
	automation: AutomationListItem;
	projectName: string;
}) {
	return (
		<>
			<SummarySection title="Schedule" variant="sheet">
				<dl className={REFERENCE_SHEET_ROW_GROUP}>
					{getAutomationStatusRows(automation).map((row) => (
						<SummaryRow key={row.label} label={row.label}>
							{row.value}
						</SummaryRow>
					))}
				</dl>
			</SummarySection>
			<SummarySection title="Details" variant="sheet">
				<dl className={REFERENCE_SHEET_ROW_GROUP}>
					<SummaryRow label="Runs in">Cloud</SummaryRow>
					<SummaryRow label="Project">{projectName}</SummaryRow>
					<SummaryRow label="Repeats">
						{getAutomationScheduleKindLabel(
							getAutomationScheduleKind(automation.schedule),
						)}
					</SummaryRow>
					<SummaryRow label="Model">
						{findChatModel(automation.model)?.name ?? automation.model}
					</SummaryRow>
					<SummaryRow label="Reasoning">
						{findReasoningEffort(automation.reasoningEffort)?.name ??
							automation.reasoningEffort}
					</SummaryRow>
				</dl>
			</SummarySection>
		</>
	);
}

function SummaryRow({
	label,
	children,
}: {
	label: string;
	children: React.ReactNode;
}) {
	return (
		<div className={REFERENCE_SHEET_ROW}>
			<dt className="shrink-0">{label}</dt>
			<dd
				className="min-w-0 truncate text-right"
				title={typeof children === "string" ? children : undefined}
			>
				{children}
			</dd>
		</div>
	);
}
