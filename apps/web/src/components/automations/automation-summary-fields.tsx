import { getAutomationScheduleKind } from "@workspace/ai/automation-schedule";
import { SummarySection } from "@workspace/ui/components/summary-section";
import {
	REFERENCE_SHEET_ROW,
	REFERENCE_SHEET_ROW_GROUP,
} from "@workspace/ui/lib/reference-sheet-styles";
import type * as React from "react";
import { findChatModel, findReasoningEffort } from "@/lib/ai/models";
import { getAutomationStatusRows } from "./automation-status-rows";
import type { AutomationListItem } from "./automation-types";
import { getAutomationScheduleKindLabel } from "./automation-utils";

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
