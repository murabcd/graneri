import * as React from "react";

/**
 * Returns `value` while it is defined. While it is `undefined` (a reactive
 * query reloading for new arguments), returns the last defined value seen in
 * the same `scope` instead of flashing an empty state. A retained value never
 * crosses scopes. `value` must keep its identity between renders when unchanged.
 */
export const useRetainedValue = <Value>(
	scope: string | null,
	value: Value | undefined,
): Value | undefined => {
	const [retained, setRetained] = React.useState<{
		scope: string | null;
		value: Value;
	} | null>(null);
	if (
		value !== undefined &&
		(retained?.value !== value || retained.scope !== scope)
	) {
		// Adjust state during render so the retained value is never a frame stale.
		setRetained({ scope, value });
	}
	if (value !== undefined) {
		return value;
	}
	return retained?.scope === scope ? retained.value : undefined;
};
