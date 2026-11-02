import * as React from "react";

const SCROLL_RAIL_ACTIVE_ATTRIBUTE = "data-scroll-rail-active";

export const SCROLL_RAIL_HIDE_DELAY_MS = 650;

function setScrollRailActive(element: Element, active: boolean) {
	if (active) {
		element.setAttribute(SCROLL_RAIL_ACTIVE_ATTRIBUTE, "true");
		return;
	}

	element.removeAttribute(SCROLL_RAIL_ACTIVE_ATTRIBUTE);
}

function ScrollRailVisibilityProvider() {
	React.useEffect(() => {
		const lastScrolledAt = new Map<Element, number>();
		let hideTimeout = 0;

		const scheduleHide = (delayMs: number) => {
			hideTimeout = window.setTimeout(hideIdleScrollRails, delayMs);
		};

		// One shared timer hides every rail whose element has been idle for the
		// hide delay, so scroll events never churn per-element timers.
		const hideIdleScrollRails = () => {
			const now = performance.now();
			let nextDelay = Number.POSITIVE_INFINITY;

			for (const [element, scrolledAt] of lastScrolledAt) {
				const remaining = scrolledAt + SCROLL_RAIL_HIDE_DELAY_MS - now;
				if (remaining > 0) {
					nextDelay = Math.min(nextDelay, remaining);
					continue;
				}

				setScrollRailActive(element, false);
				lastScrolledAt.delete(element);
			}

			hideTimeout = 0;
			if (Number.isFinite(nextDelay)) {
				scheduleHide(nextDelay);
			}
		};

		const handleScroll = (event: Event) => {
			const target = event.target;

			if (!(target instanceof Element)) {
				return;
			}

			setScrollRailActive(target, true);
			lastScrolledAt.set(target, performance.now());

			if (hideTimeout === 0) {
				scheduleHide(SCROLL_RAIL_HIDE_DELAY_MS);
			}
		};

		const listenerOptions = { capture: true, passive: true };
		document.addEventListener("scroll", handleScroll, listenerOptions);

		return () => {
			document.removeEventListener("scroll", handleScroll, listenerOptions);
			window.clearTimeout(hideTimeout);
			for (const element of lastScrolledAt.keys()) {
				setScrollRailActive(element, false);
			}
		};
	}, []);

	return null;
}

export { ScrollRailVisibilityProvider };
