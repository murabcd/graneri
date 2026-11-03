import { Button } from "@workspace/ui/components/button";
import { ScrollArea } from "@workspace/ui/components/scroll-area";
import {
	Sheet,
	SheetContent,
	SheetFooter,
	SheetHeader,
	SheetTitle,
	SheetTrigger,
} from "@workspace/ui/components/sheet";
import { SummarySection } from "@workspace/ui/components/summary-section";
import { REFERENCE_SHEET_SECTION_GROUP } from "@workspace/ui/lib/reference-sheet-styles";
import { Pencil } from "lucide-react";
import * as React from "react";
import type { Doc } from "../../../../../convex/_generated/dataModel";
import {
	AutomationResults,
	AutomationResultsBoundary,
} from "./automation-results";
import { AutomationSummaryFields } from "./automation-summary-fields";
import type { AutomationListItem } from "./automation-types";

export function AutomationDetailsSheet({
	automation,
	projects,
	children,
	onEditAutomation,
	onOpenChat,
}: {
	automation: AutomationListItem;
	projects: Array<Pick<Doc<"projects">, "_id" | "name">> | undefined;
	children: React.ReactElement;
	onEditAutomation: (automationId: AutomationListItem["id"]) => void;
	onOpenChat: (chatId: string) => void;
}) {
	const [open, setOpen] = React.useState(false);
	const preventCloseAutoFocusRef = React.useRef(false);
	const handOff = (action: () => void) => {
		preventCloseAutoFocusRef.current = true;
		setOpen(false);
		action();
	};
	return (
		<Sheet modal={false} open={open} onOpenChange={setOpen}>
			<SheetTrigger asChild>{children}</SheetTrigger>
			<SheetContent
				side="right"
				variant="floating"
				aria-describedby={undefined}
				className="gap-0 overflow-hidden p-0"
				onCloseAutoFocus={(event) => {
					if (preventCloseAutoFocusRef.current) {
						event.preventDefault();
						preventCloseAutoFocusRef.current = false;
					}
				}}
			>
				<SheetHeader className="shrink-0 p-4 pr-12">
					<SheetTitle>Summary</SheetTitle>
				</SheetHeader>
				<ScrollArea
					className="min-h-0 flex-1"
					viewportClassName="scroll-fade-b px-4 pb-4 [--scroll-fade-reveal:2rem]"
				>
					<AutomationSummaryContent
						automation={automation}
						projects={projects}
						onOpenChat={(chatId) => handOff(() => onOpenChat(chatId))}
					/>
				</ScrollArea>
				<SheetFooter className="shrink-0">
					<Button
						variant="outline"
						onClick={() => handOff(() => onEditAutomation(automation.id))}
					>
						<Pencil data-icon="inline-start" />
						Edit automation
					</Button>
				</SheetFooter>
			</SheetContent>
		</Sheet>
	);
}

function AutomationSummaryContent({
	automation,
	projects,
	onOpenChat,
}: Pick<
	React.ComponentProps<typeof AutomationDetailsSheet>,
	"automation" | "projects" | "onOpenChat"
>) {
	let projectName = "None";
	if (automation.projectId !== null) {
		projectName =
			projects === undefined
				? "Loading…"
				: (projects.find((project) => project._id === automation.projectId)
						?.name ?? "Unavailable project");
	}
	return (
		<div className={REFERENCE_SHEET_SECTION_GROUP}>
			<AutomationSummaryFields
				automation={automation}
				projectName={projectName}
			/>
			<SummarySection title="Previous runs" variant="sheet">
				<AutomationResultsBoundary key={automation.id}>
					<AutomationResults
						automation={automation}
						projectName={projectName}
						onOpenChat={onOpenChat}
					/>
				</AutomationResultsBoundary>
			</SummarySection>
		</div>
	);
}
