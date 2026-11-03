import { APPLICATION_SHORTCUTS } from "@workspace/platform/application-shortcuts";
import { Input } from "@workspace/ui/components/input";
import { Kbd, KbdGroup } from "@workspace/ui/components/kbd";
import { ScrollArea } from "@workspace/ui/components/scroll-area";
import {
	Sheet,
	SheetContent,
	SheetDescription,
	SheetHeader,
	SheetTitle,
} from "@workspace/ui/components/sheet";
import {
	REFERENCE_SHEET_ROW,
	REFERENCE_SHEET_ROW_GROUP,
	REFERENCE_SHEET_SECTION_GROUP,
	REFERENCE_SHEET_SECTION_HEADING,
} from "@workspace/ui/lib/reference-sheet-styles";
import { cn } from "cn";
import { Search } from "lucide-react";
import * as React from "react";

const SHORTCUT_SECTIONS = [
	"General",
	"Navigation",
	"Content",
	"Window",
] as const;

export function KeyboardShortcutsSheet({
	open,
	onOpenChange,
	onReturnFocus,
}: {
	open: boolean;
	onOpenChange: (open: boolean) => void;
	onReturnFocus: () => void;
}) {
	const [query, setQuery] = React.useState("");
	const interactedOutsideRef = React.useRef(false);
	const normalizedQuery = query.trim().toLocaleLowerCase();
	const sections = SHORTCUT_SECTIONS.map((section) => ({
		section,
		shortcuts: APPLICATION_SHORTCUTS.filter(
			(shortcut) =>
				shortcut.section === section &&
				(normalizedQuery.length === 0 ||
					shortcut.label.toLocaleLowerCase().includes(normalizedQuery)),
		),
	})).filter(({ shortcuts }) => shortcuts.length > 0);

	const handleOpenChange = (nextOpen: boolean) => {
		if (!nextOpen) {
			setQuery("");
		}

		onOpenChange(nextOpen);
	};

	return (
		<Sheet modal={false} open={open} onOpenChange={handleOpenChange}>
			<SheetContent
				side="right"
				variant="floating"
				className="gap-0 overflow-hidden p-0"
				onOpenAutoFocus={() => {
					interactedOutsideRef.current = false;
				}}
				onInteractOutside={() => {
					interactedOutsideRef.current = true;
				}}
				onCloseAutoFocus={(event) => {
					if (!event.defaultPrevented && !interactedOutsideRef.current) {
						event.preventDefault();
						onReturnFocus();
					}
				}}
			>
				<SheetHeader className="shrink-0 gap-4 p-4">
					<div>
						<SheetTitle className="pr-8">Keyboard shortcuts</SheetTitle>
						<SheetDescription className="sr-only">
							Search and review Graneri keyboard shortcuts.
						</SheetDescription>
					</div>
					<div className="relative">
						<Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
						<Input
							autoFocus
							aria-label="Search shortcuts"
							className="h-8 bg-secondary pr-2 pl-8 focus-visible:border-input focus-visible:ring-0"
							name="shortcut-search"
							placeholder="Search shortcuts"
							value={query}
							onChange={(event) => setQuery(event.target.value)}
						/>
					</div>
				</SheetHeader>
				<ScrollArea
					className="min-h-0 flex-1"
					viewportClassName="scroll-fade-b px-4 pb-4 [--scroll-fade-reveal:2rem]"
				>
					{sections.length > 0 ? (
						<div className={REFERENCE_SHEET_SECTION_GROUP}>
							{sections.map(({ section, shortcuts }) => (
								<section key={section} aria-labelledby={`shortcuts-${section}`}>
									<h2
										id={`shortcuts-${section}`}
										className={cn("mb-2", REFERENCE_SHEET_SECTION_HEADING)}
									>
										{section}
									</h2>
									<div className={REFERENCE_SHEET_ROW_GROUP}>
										{shortcuts.map((shortcut) => (
											<div key={shortcut.id} className={REFERENCE_SHEET_ROW}>
												<span>{shortcut.label}</span>
												<KbdGroup className="shrink-0">
													{shortcut.keys.map((key) => (
														<Kbd
															key={key}
															className="border border-border/70 bg-muted/50"
														>
															{key}
														</Kbd>
													))}
												</KbdGroup>
											</div>
										))}
									</div>
								</section>
							))}
						</div>
					) : (
						<p className="py-12 text-center text-sm text-muted-foreground">
							No shortcuts found
						</p>
					)}
				</ScrollArea>
			</SheetContent>
		</Sheet>
	);
}
