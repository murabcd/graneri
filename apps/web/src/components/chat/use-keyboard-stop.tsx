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
import * as React from "react";

// Escape stops a short reply at once and asks before
// discarding one that has been working for a while.
const CONFIRM_STOP_AFTER_MS = 10_000;

export function useKeyboardStop({
	canStop,
	onStop,
}: {
	canStop: boolean;
	onStop: () => void;
}) {
	const [reply, setReply] = React.useState<{
		startedAt: number;
		isConfirmOpen: boolean;
	} | null>(() =>
		canStop ? { startedAt: Date.now(), isConfirmOpen: false } : null,
	);
	// Reset only this reply's timing and dialog before committing a turn change.
	// Keeping the composer mounted preserves its draft and focus.
	if (canStop !== (reply !== null)) {
		setReply(canStop ? { startedAt: Date.now(), isConfirmOpen: false } : null);
	}
	const setIsConfirmOpen = React.useCallback((isConfirmOpen: boolean) => {
		setReply((current) => current && { ...current, isConfirmOpen });
	}, []);

	const onKeyDown = React.useCallback(
		(event: KeyboardEvent) => {
			if (
				event.key !== "Escape" ||
				!canStop ||
				event.defaultPrevented ||
				event.repeat ||
				event.isComposing
			) {
				return;
			}
			event.preventDefault();
			const startedAt = reply?.startedAt ?? Date.now();
			if (Date.now() - startedAt >= CONFIRM_STOP_AFTER_MS) {
				setIsConfirmOpen(true);
				return;
			}
			onStop();
		},
		[canStop, onStop, reply, setIsConfirmOpen],
	);

	const confirmDialog = (
		<AlertDialog
			open={reply?.isConfirmOpen ?? false}
			onOpenChange={setIsConfirmOpen}
		>
			<AlertDialogContent>
				<AlertDialogHeader>
					<AlertDialogTitle>Stop this response?</AlertDialogTitle>
					<AlertDialogDescription>
						You can ask again or send a follow-up anytime
					</AlertDialogDescription>
				</AlertDialogHeader>
				<AlertDialogFooter>
					<AlertDialogCancel autoFocus>Keep thinking</AlertDialogCancel>
					<AlertDialogAction onClick={onStop}>Stop</AlertDialogAction>
				</AlertDialogFooter>
			</AlertDialogContent>
		</AlertDialog>
	);

	return { confirmDialog, onKeyDown };
}
