import {
	createBrowserFrameScheduler,
	type FrameScheduler,
} from "./browser-frame-scheduler";

/** Coalesce live snapshots to one frame; completion publishes the whole answer. */
export const createChatTextPresentation = (
	initialText: string,
	{
		scheduleFrame = createBrowserFrameScheduler(globalThis),
		isHidden = () => globalThis.document?.visibilityState === "hidden",
	}: { scheduleFrame?: FrameScheduler; isHidden?: () => boolean } = {},
) => {
	let target = initialText;
	let visible = initialText;
	let cancelFrame: (() => void) | undefined;
	const listeners = new Set<() => void>();
	let snapshot = { text: visible, isPending: false };

	const publish = () => {
		const isPending = visible.length < target.length;
		if (snapshot.text === visible && snapshot.isPending === isPending) return;
		snapshot = { text: visible, isPending };
		for (const listener of listeners) listener();
	};
	const cancel = () => {
		cancelFrame?.();
		cancelFrame = undefined;
	};
	const schedule = () => {
		if (cancelFrame || visible === target || listeners.size === 0) return;
		cancelFrame = scheduleFrame(() => {
			cancelFrame = undefined;
			visible = target;
			publish();
		});
	};

	return {
		getSnapshot: () => snapshot,
		subscribe(listener: () => void) {
			listeners.add(listener);
			schedule();
			return () => {
				listeners.delete(listener);
				if (listeners.size === 0) cancel();
			};
		},
		update(text: string, isStreaming: boolean) {
			const appended = text.startsWith(target);
			target = text;
			if (!isStreaming || !appended || isHidden()) {
				cancel();
				visible = target;
			}
			publish();
			schedule();
		},
	};
};
