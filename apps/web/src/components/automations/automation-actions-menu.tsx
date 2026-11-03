import {
	AlertDialog,
	AlertDialogAction,
	AlertDialogCancel,
	AlertDialogContent,
	AlertDialogDescription,
	AlertDialogFooter,
	AlertDialogHeader,
	AlertDialogTitle,
} from "@workspace/ui/components/alert-dialog";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuGroup,
	DropdownMenuItem,
	DropdownMenuSeparator,
	DropdownMenuTrigger,
} from "@workspace/ui/components/dropdown-menu";
import { MoreHorizontal, Pause, Pencil, Play, Trash2 } from "lucide-react";
import * as React from "react";
import type { AutomationListItem } from "./automation-types";

type AutomationActionsMenuProps = {
	automation: AutomationListItem;
	onDeleteAutomation: (automationId: AutomationListItem["id"]) => void;
	onEditAutomation: (automationId: AutomationListItem["id"]) => void;
	onRunAutomationNow: (automationId: AutomationListItem["id"]) => Promise<void>;
	onToggleAutomationPaused: (automationId: AutomationListItem["id"]) => void;
};

export function AutomationActionsMenu({
	automation,
	onDeleteAutomation,
	onEditAutomation,
	onRunAutomationNow,
	onToggleAutomationPaused,
}: AutomationActionsMenuProps) {
	const [confirmDeleteOpen, setConfirmDeleteOpen] = React.useState(false);
	const [isRunningNow, setIsRunningNow] = React.useState(false);
	const handleRunNow = React.useCallback(async () => {
		if (isRunningNow) {
			return;
		}

		setIsRunningNow(true);
		try {
			await onRunAutomationNow(automation.id);
		} finally {
			setIsRunningNow(false);
		}
	}, [automation.id, isRunningNow, onRunAutomationNow]);

	return (
		<>
			<DropdownMenu>
				<DropdownMenuTrigger asChild>
					<button
						type="button"
						data-automation-actions
						className="flex aspect-square size-5 shrink-0 cursor-pointer items-center justify-center rounded-md p-0 text-muted-foreground opacity-0 outline-hidden transition-[color,opacity] group-hover:opacity-100 hover:bg-accent hover:text-accent-foreground focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-ring data-[state=open]:opacity-100 data-[state=open]:text-foreground"
						aria-label={`Open actions for ${automation.title}`}
					>
						<MoreHorizontal className="size-4" />
					</button>
				</DropdownMenuTrigger>
				<DropdownMenuContent align="end">
					<DropdownMenuGroup>
						<DropdownMenuItem onSelect={() => onEditAutomation(automation.id)}>
							<Pencil className="size-4" />
							Edit
						</DropdownMenuItem>
						<DropdownMenuItem
							disabled={isRunningNow}
							onSelect={() => void handleRunNow()}
						>
							<Play className="size-4" />
							{isRunningNow ? "Running" : "Run now"}
						</DropdownMenuItem>
						<DropdownMenuItem
							onSelect={() => onToggleAutomationPaused(automation.id)}
						>
							<Pause className="size-4" />
							{automation.isPaused ? "Resume" : "Pause"}
						</DropdownMenuItem>
					</DropdownMenuGroup>
					<DropdownMenuSeparator />
					<DropdownMenuGroup>
						<DropdownMenuItem
							variant="destructive"
							onSelect={() => setConfirmDeleteOpen(true)}
						>
							<Trash2 className="size-4" />
							Delete
						</DropdownMenuItem>
					</DropdownMenuGroup>
				</DropdownMenuContent>
			</DropdownMenu>
			<AlertDialog open={confirmDeleteOpen} onOpenChange={setConfirmDeleteOpen}>
				<AlertDialogContent>
					<AlertDialogHeader>
						<AlertDialogTitle>Are you absolutely sure?</AlertDialogTitle>
						<AlertDialogDescription>
							This action cannot be undone. This will delete your automation.
						</AlertDialogDescription>
					</AlertDialogHeader>
					<AlertDialogFooter>
						<AlertDialogCancel>Cancel</AlertDialogCancel>
						<AlertDialogAction
							onClick={() => onDeleteAutomation(automation.id)}
							className="bg-destructive/10 text-destructive hover:bg-destructive/20 focus-visible:border-destructive/40 focus-visible:ring-destructive/20 dark:bg-destructive/20 dark:hover:bg-destructive/30 dark:focus-visible:ring-destructive/40"
						>
							Delete
						</AlertDialogAction>
					</AlertDialogFooter>
				</AlertDialogContent>
			</AlertDialog>
		</>
	);
}
