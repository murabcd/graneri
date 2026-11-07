import * as React from "react";

/**
 * Owns the pending state of one user-triggered async action.
 *
 * The in-flight guard is a ref so a second trigger in the same frame (double
 * click, Enter + click) is rejected before React re-renders, and the exposed
 * `isPending` flag stays true until the action's promise settles rather than
 * dropping as soon as a synchronous callback returns.
 */
export const useSingleFlightAction = () => {
	const inFlightRef = React.useRef(false);
	const [isPending, setIsPending] = React.useState(false);

	const run = React.useCallback(
		async <Result>(
			action: () => Promise<Result>,
		): Promise<{ status: "completed"; value: Result } | { status: "busy" }> => {
			if (inFlightRef.current) {
				return { status: "busy" };
			}

			inFlightRef.current = true;
			setIsPending(true);
			try {
				return { status: "completed", value: await action() };
			} finally {
				inFlightRef.current = false;
				setIsPending(false);
			}
		},
		[],
	);

	return { isPending, run };
};
