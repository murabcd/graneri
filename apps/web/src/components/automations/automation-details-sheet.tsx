import { Button } from "@workspace/ui/components/button";
import { ScrollArea } from "@workspace/ui/components/scroll-area";
import {
	Sheet,
	SheetContent,
	SheetDescription,
	SheetFooter,
	SheetHeader,
	SheetTitle,
	SheetTrigger,
} from "@workspace/ui/components/sheet";
import { Pencil } from "lucide-react";
import * as React from "react";
import type { AutomationListItem } from "./automation-types";
import { getAutomationSchedulePeriodLabel } from "./automation-utils";

const STATUS_LABELS = {
	active: "Active",
	paused: "Paused",
	completed: "Completed",
} satisfies Record<AutomationListItem["status"], string>;

const DELIVERY_LABELS = {
	always: "Every result",
	failed_runs_only: "Failed runs only",
	meaningful_change: "Meaningful changes",
} satisfies Record<AutomationListItem["deliveryPolicy"], string>;

export function AutomationDetailsSheet({
	automation,
	children,
	onEditAutomation,
}: {
	automation: AutomationListItem;
	children: React.ReactElement;
	onEditAutomation: (automationId: AutomationListItem["id"]) => void;
}) {
	const [open, setOpen] = React.useState(false);
	const preventCloseAutoFocusRef = React.useRef(false);

	return (
		<Sheet modal={false} open={open} onOpenChange={setOpen}>
			<SheetTrigger asChild>{children}</SheetTrigger>
			<SheetContent
				side="right"
				variant="floating"
				className="gap-0 overflow-hidden p-0"
				onCloseAutoFocus={(event) => {
					if (preventCloseAutoFocusRef.current) {
						event.preventDefault();
						preventCloseAutoFocusRef.current = false;
					}
				}}
			>
				<SheetHeader className="shrink-0 p-4 pr-12">
					<SheetTitle className="break-words">{automation.title}</SheetTitle>
					<SheetDescription>Scheduled automation</SheetDescription>
				</SheetHeader>
				<ScrollArea
					className="min-h-0 flex-1"
					viewportClassName="scroll-fade-b px-4 pb-4 [--scroll-fade-reveal:2rem]"
				>
					<AutomationDefinitionDetails automation={automation} />
				</ScrollArea>
				<SheetFooter className="shrink-0">
					<Button
						variant="outline"
						onClick={() => {
							preventCloseAutoFocusRef.current = true;
							setOpen(false);
							onEditAutomation(automation.id);
						}}
					>
						<Pencil data-icon="inline-start" />
						Edit automation
					</Button>
				</SheetFooter>
			</SheetContent>
		</Sheet>
	);
}

function AutomationDefinitionDetails({
	automation,
}: {
	automation: AutomationListItem;
}) {
	const dateFormatter = new Intl.DateTimeFormat(undefined, {
		dateStyle: "medium",
		timeStyle: "short",
		timeZone: automation.schedule.timezone,
	});
	const details = [
		{ label: "Status", value: STATUS_LABELS[automation.status] },
		{ label: "Schedule", value: getAutomationSchedulePeriodLabel(automation) },
		{ label: "Timezone", value: automation.schedule.timezone },
		{
			label: "Next run",
			value:
				automation.nextRunAt === null
					? "Not scheduled"
					: dateFormatter.format(automation.nextRunAt),
		},
		{
			label: "Last run",
			value:
				automation.lastRunAt === null
					? "Hasn't run yet"
					: dateFormatter.format(automation.lastRunAt),
		},
		{ label: "Scope", value: automation.target.label },
		{
			label: "Destination",
			value:
				automation.destination === "current_chat"
					? "Attached chat"
					: "Dedicated result chat",
		},
		{
			label: "Notifications",
			value: DELIVERY_LABELS[automation.deliveryPolicy],
		},
	];

	return (
		<div className="flex flex-col gap-6">
			<section className="flex flex-col gap-2" aria-label="Prompt">
				<h2 className="text-xs font-medium text-muted-foreground">Prompt</h2>
				<p className="whitespace-pre-wrap break-words text-sm">
					{automation.prompt}
				</p>
			</section>
			<dl className="flex flex-col gap-4">
				{details.map(({ label, value }) => (
					<div key={label} className="flex flex-col gap-1">
						<dt className="text-xs font-medium text-muted-foreground">
							{label}
						</dt>
						<dd className="break-words text-sm">{value}</dd>
					</div>
				))}
			</dl>
			{automation.stopCondition ? (
				<section className="flex flex-col gap-2" aria-label="Stop condition">
					<h2 className="text-xs font-medium text-muted-foreground">
						Stop condition
					</h2>
					<p className="whitespace-pre-wrap break-words text-sm">
						{automation.stopCondition}
					</p>
				</section>
			) : null}
		</div>
	);
}
