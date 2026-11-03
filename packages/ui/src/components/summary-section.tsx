import { cn } from "cn";
import { ChevronRight } from "lucide-react";
import * as React from "react";
import { REFERENCE_SHEET_SECTION_HEADING } from "../lib/reference-sheet-styles";
import {
	Collapsible,
	CollapsibleContent,
	CollapsibleTrigger,
} from "./collapsible";

export function SummarySection({
	children,
	defaultOpen = true,
	title,
	variant = "sidebar",
}: {
	children: React.ReactNode;
	defaultOpen?: boolean;
	title: string;
	variant?: "sidebar" | "sheet";
}) {
	const contentId = React.useId();

	return (
		<Collapsible
			defaultOpen={defaultOpen}
			className="group/collapsible"
			role="region"
			aria-label={title}
		>
			<h2 className={variant === "sheet" ? "mb-2" : undefined}>
				<CollapsibleTrigger
					aria-controls={contentId}
					className={cn(
						"group/label flex w-full cursor-pointer items-center justify-start gap-1.5 rounded-lg outline-hidden focus-visible:ring-2",
						variant === "sheet"
							? [REFERENCE_SHEET_SECTION_HEADING, "focus-visible:ring-ring"]
							: "h-8 px-3 text-xs font-medium text-sidebar-foreground/60 focus-visible:ring-sidebar-ring",
					)}
				>
					<span>{title}</span>
					<ChevronRight
						aria-hidden="true"
						className={cn(
							"mt-px size-3 shrink-0 opacity-0 transition-[opacity,transform] group-hover/label:opacity-100 group-focus-visible/label:opacity-100",
							"group-data-[state=open]/collapsible:rotate-90",
						)}
					/>
				</CollapsibleTrigger>
			</h2>
			<CollapsibleContent
				id={contentId}
				className={cn(
					"min-w-0 overflow-hidden",
					variant === "sidebar" && "px-1 pb-2",
				)}
			>
				{children}
			</CollapsibleContent>
		</Collapsible>
	);
}
