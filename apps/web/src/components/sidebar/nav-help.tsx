import {
	isDesktopRuntime,
	openDesktopExternalUrl,
} from "@workspace/platform/desktop";
import { Button } from "@workspace/ui/components/button";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuTrigger,
} from "@workspace/ui/components/dropdown-menu";
import { useSidebarShell } from "@workspace/ui/components/sidebar";
import {
	Tooltip,
	TooltipContent,
	TooltipTrigger,
} from "@workspace/ui/components/tooltip";
import { ArrowDownToLine, CircleQuestionMark, Keyboard } from "lucide-react";
import * as React from "react";
import { toast } from "sonner";
import { KeyboardShortcutsSheet } from "@/components/sidebar/keyboard-shortcuts-sheet";
import { ShortcutHint } from "@/components/sidebar/shortcut-hint";
import { useApplicationShortcut } from "@/hooks/use-application-shortcut";
import { useDropdownPopoverHandoff } from "@/hooks/use-dropdown-popover-handoff";
import { useApplicationCommand } from "@/lib/application-command";
import { resolveLatestDesktopDownloadUrl } from "@/lib/desktop-release";

export function NavHelp() {
	const { isMobile } = useSidebarShell();
	const helpButtonRef = React.useRef<HTMLButtonElement>(null);
	const [preparingDesktopDownload, setPreparingDesktopDownload] =
		React.useState(false);
	const [shortcutsOpen, setShortcutsOpen] = React.useState(false);
	const desktopDownloadInFlightRef = React.useRef(false);
	const isDesktopApp = isDesktopRuntime();
	// Escape returns focus to where the sheet was opened from. Opening from the
	// help menu leaves no live focus target, so it falls back to the help button.
	const shortcutsReturnFocusRef = React.useRef<Element | null>(null);
	const openKeyboardShortcuts = React.useCallback(() => {
		shortcutsReturnFocusRef.current = document.activeElement;
		setShortcutsOpen(true);
	}, []);
	const returnFocusFromShortcuts = React.useCallback(() => {
		const target = shortcutsReturnFocusRef.current;
		shortcutsReturnFocusRef.current = null;
		if (
			target instanceof HTMLElement &&
			target !== document.body &&
			target.isConnected
		) {
			target.focus();
		} else {
			helpButtonRef.current?.focus();
		}
	}, []);
	const {
		preparePopoverOpen: prepareShortcutsOpen,
		completePopoverOpen: completeShortcutsOpen,
		preventCloseAutoFocusRef,
	} = useDropdownPopoverHandoff(openKeyboardShortcuts);
	useApplicationCommand("open-keyboard-shortcuts", openKeyboardShortcuts);

	useApplicationShortcut("keyboard-shortcuts", openKeyboardShortcuts);

	const handleDesktopDownload = React.useCallback(async () => {
		if (desktopDownloadInFlightRef.current) {
			return;
		}

		desktopDownloadInFlightRef.current = true;
		setPreparingDesktopDownload(true);

		try {
			const downloadUrl = await resolveLatestDesktopDownloadUrl();

			if (await openDesktopExternalUrl(downloadUrl)) {
				return;
			}

			window.location.assign(downloadUrl);
		} catch {
			toast.error("Failed to open the latest desktop download");
		} finally {
			desktopDownloadInFlightRef.current = false;
			setPreparingDesktopDownload(false);
		}
	}, []);

	return (
		<>
			<DropdownMenu>
				<Tooltip>
					<TooltipTrigger asChild>
						<DropdownMenuTrigger asChild>
							<Button
								type="button"
								variant="ghost"
								size="icon"
								ref={helpButtonRef}
								aria-label="Help and downloads"
								className="size-8 shrink-0 text-muted-foreground data-[state=open]:bg-sidebar-accent data-[state=open]:text-sidebar-accent-foreground hover:bg-sidebar-accent hover:text-sidebar-accent-foreground"
							>
								<CircleQuestionMark />
							</Button>
						</DropdownMenuTrigger>
					</TooltipTrigger>
					<TooltipContent side="right">Open help menu</TooltipContent>
				</Tooltip>
				<DropdownMenuContent
					className="min-w-56 rounded-lg"
					side={isMobile ? "bottom" : "right"}
					align="end"
					sideOffset={4}
					onCloseAutoFocus={(event) => {
						if (preventCloseAutoFocusRef.current) {
							event.preventDefault();
							preventCloseAutoFocusRef.current = false;
						}
						completeShortcutsOpen();
					}}
				>
					{!isDesktopApp ? (
						<DropdownMenuItem
							className="h-8 gap-2 px-2"
							onSelect={() => void handleDesktopDownload()}
							disabled={preparingDesktopDownload}
						>
							<ArrowDownToLine />
							{preparingDesktopDownload
								? "Preparing download..."
								: "Download app"}
						</DropdownMenuItem>
					) : null}
					<DropdownMenuItem
						className="group/keyboard-shortcuts-item h-8 gap-2 px-2"
						onSelect={() => prepareShortcutsOpen()}
					>
						<Keyboard />
						Keyboard shortcuts
						<ShortcutHint
							keyLabel="/"
							className="border border-border/60 bg-muted px-1.5 opacity-0 transition-opacity duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] group-hover/keyboard-shortcuts-item:opacity-100 group-focus-visible/keyboard-shortcuts-item:opacity-100"
						/>
					</DropdownMenuItem>
				</DropdownMenuContent>
			</DropdownMenu>
			<KeyboardShortcutsSheet
				open={shortcutsOpen}
				onOpenChange={setShortcutsOpen}
				onReturnFocus={returnFocusFromShortcuts}
			/>
		</>
	);
}
