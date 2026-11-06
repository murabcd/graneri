// Chat transcript scrolling.
//
// Scroll state is the distance from the bottom edge. Sending a message adds a
// response spacer below the transcript and settles the viewport just above the
// bottom, which lifts the new message toward the top; the reply then grows into
// the spacer, so the screen stays still. The view follows new output only after
// the reader returns to the bottom on purpose (scrolling down or the jump
// button). User intent comes from wheel, keyboard, touch, and scrollbar input,
// never from scroll events alone, so programmatic scrolling cannot change it.

export const CHAT_THREAD_AT_BOTTOM_PX = 24;
const RESPONSE_SPACER_VIEWPORT_RATIO = 2 / 3;
const RESPONSE_SPACER_MIN_CLEARANCE_PX = 240;
// Settling one pixel short of the bottom counts as "near bottom" for the jump
// button without enabling follow, so the reply does not drag the view.
const PLACED_DISTANCE_PX = 1;
const PLACE_DURATION_MS = 500;
const JUMP_DURATION_MS = 260;
const SCROLL_INTENT_MS = 1000;
const TOUCH_INTENT_PX = 8;
const HISTORY_START_THRESHOLD_PX = 64;
const COMPOSER_CLEARANCE_PX = 16;
const ACTIVE_ANCHOR_VIEWPORT_RATIO = 1 / 3;
const LAYOUT_EPSILON_PX = 0.5;

export const CHAT_THREAD_COMPOSER_CLEARANCE_VAR =
	"--chat-thread-composer-clearance";

export type ChatThreadScrollAlign = "start" | "center" | "end" | "nearest";

export type ChatThreadScrollToMessageOptions = {
	align?: ChatThreadScrollAlign;
	behavior?: ScrollBehavior;
	scrollMargin?: number;
};

export type ChatThreadScrollSnapshot = {
	nearStart: boolean;
	showJumpButton: boolean;
};

export type ChatThreadVisibility = {
	currentAnchorId: string | null;
	visibleMessageIds: string[];
};

type ScrollIntent = {
	direction: "toward-bottom" | "away-from-bottom" | "unknown";
	expiresAt: number;
};

type ChatThreadItem = {
	anchorable: boolean;
	element: HTMLElement;
	scrollAnchor: boolean;
};

// The first visible row and its position within the scrolled content.
type ViewportAnchor = { element: HTMLElement; contentTop: number };

type ChatThreadElements = {
	viewport: HTMLElement;
	transcript: HTMLElement;
	spacer: HTMLElement;
};

const easeOutCubic = (progress: number) => 1 - (1 - progress) ** 3;

// Critically damped spring (no bounce) that settles within the duration.
const SPRING_STIFFNESS = 7.4;
const easeSpring = (progress: number) => {
	const time = progress * SPRING_STIFFNESS;
	return 1 - (1 + time) * Math.exp(-time);
};

const AWAY_KEYS = new Set(["ArrowUp", "Home", "PageUp"]);
const TOWARD_KEYS = new Set(["ArrowDown", "End", "PageDown"]);

const isEditableTarget = (target: EventTarget | null) =>
	target instanceof HTMLElement &&
	(target.isContentEditable ||
		target.closest("input, textarea, select, [contenteditable='true']") !==
			null);

// Browser boundaries the engine depends on; tests supply their own.
export type ChatThreadScrollEnvironment = {
	observeResize: (
		targets: Element[],
		onResize: (target: Element) => void,
	) => () => void;
	prefersReducedMotion: () => boolean;
};

const browserEnvironment: ChatThreadScrollEnvironment = {
	observeResize(targets, onResize) {
		const observer = new ResizeObserver((entries) => {
			for (const entry of entries) onResize(entry.target);
		});
		for (const target of targets) observer.observe(target);
		return () => observer.disconnect();
	},
	prefersReducedMotion: () =>
		typeof window.matchMedia === "function" &&
		window.matchMedia("(prefers-reduced-motion: reduce)").matches,
};

const arraysEqual = (left: string[], right: string[]) =>
	left.length === right.length &&
	left.every((value, index) => value === right[index]);

class SnapshotStore<T> {
	#listeners = new Set<() => void>();
	#snapshot: T;
	#equals: (left: T, right: T) => boolean;

	constructor(initial: T, equals: (left: T, right: T) => boolean) {
		this.#snapshot = initial;
		this.#equals = equals;
	}

	get = () => this.#snapshot;

	set(next: T) {
		if (this.#equals(this.#snapshot, next)) return;
		this.#snapshot = next;
		for (const listener of this.#listeners) listener();
	}

	subscribe = (listener: () => void) => {
		this.#listeners.add(listener);
		return () => {
			this.#listeners.delete(listener);
		};
	};

	hasListeners() {
		return this.#listeners.size > 0;
	}
}

export class ChatThreadScroll {
	readonly state = new SnapshotStore<ChatThreadScrollSnapshot>(
		{ nearStart: false, showJumpButton: false },
		(left, right) =>
			left.nearStart === right.nearStart &&
			left.showJumpButton === right.showJumpButton,
	);
	readonly visibility = new SnapshotStore<ChatThreadVisibility>(
		{ currentAnchorId: null, visibleMessageIds: [] },
		(left, right) =>
			left.currentAnchorId === right.currentAnchorId &&
			arraysEqual(left.visibleMessageIds, right.visibleMessageIds),
	);

	readonly #environment: ChatThreadScrollEnvironment;
	#elements: ChatThreadElements | null = null;
	#items = new Map<string, ChatThreadItem>();
	#following = false;
	#responding = false;
	#spacerHeight = 0;
	#composerClearance = 0;
	#transcriptHeight = 0;
	#lastScrollTop = 0;
	#lastDistance = 0;
	#anchor: ViewportAnchor | null = null;
	#intent: ScrollIntent | null = null;
	#touchStartY: number | null = null;
	#cancelAnimation: (() => void) | null = null;
	#syncFrame: number | null = null;
	#cleanup: (() => void) | null = null;
	// Initial position, applied once the transcript has items.
	#pendingRestore: { distance: number | null } | null = null;
	// Sent message waiting for its turn to render before placing response room.
	#pendingPlacementId: string | null = null;
	#placedMessageId: string | null = null;
	// While a reopened transcript is still filling in, hold the restored
	// distance from the bottom until the reader or a command moves the view.
	#settleDistance: number | null = null;
	#pendingWorkQueued = false;

	constructor(environment: ChatThreadScrollEnvironment = browserEnvironment) {
		this.#environment = environment;
	}

	attach(elements: ChatThreadElements) {
		this.detach();
		this.#elements = elements;
		const { viewport, transcript } = elements;
		this.#transcriptHeight = transcript.offsetHeight;
		this.#lastScrollTop = viewport.scrollTop;
		this.#lastDistance = this.#distance();

		const stopObservingResize = this.#environment.observeResize(
			[transcript, viewport],
			(target) => {
				if (target === transcript) this.#handleTranscriptResize();
				else this.#handleViewportResize();
			},
		);

		const onScroll = () => this.#handleScroll();
		const onWheel = (event: WheelEvent) => this.#handleWheel(event);
		const onPointerDown = (event: PointerEvent) => {
			// Interacting with the transcript (e.g. opening a disclosure) ends the
			// reopen hold; a press on the scroller itself is the scrollbar.
			this.#cancelRunningAnimation();
			if (event.pointerType === "mouse" && event.target === viewport) {
				this.#setIntent("unknown");
			}
		};
		const onTouchStart = (event: TouchEvent) => {
			this.#cancelRunningAnimation();
			this.#touchStartY =
				event.touches.length === 1 ? (event.touches[0]?.clientY ?? null) : null;
		};
		const onTouchMove = (event: TouchEvent) => this.#handleTouchMove(event);
		const onKeyDown = (event: KeyboardEvent) => this.#handleKeyDown(event);

		viewport.addEventListener("scroll", onScroll, { passive: true });
		viewport.addEventListener("wheel", onWheel, { passive: true });
		viewport.addEventListener("pointerdown", onPointerDown);
		viewport.addEventListener("touchstart", onTouchStart, { passive: true });
		viewport.addEventListener("touchmove", onTouchMove, { passive: true });
		window.addEventListener("keydown", onKeyDown);

		this.#cleanup = () => {
			stopObservingResize();
			viewport.removeEventListener("scroll", onScroll);
			viewport.removeEventListener("wheel", onWheel);
			viewport.removeEventListener("pointerdown", onPointerDown);
			viewport.removeEventListener("touchstart", onTouchStart);
			viewport.removeEventListener("touchmove", onTouchMove);
			window.removeEventListener("keydown", onKeyDown);
		};
		this.#scheduleSync();
	}

	detach() {
		this.#cancelRunningAnimation();
		if (this.#syncFrame !== null) cancelAnimationFrame(this.#syncFrame);
		this.#syncFrame = null;
		this.#cleanup?.();
		this.#cleanup = null;
		this.#elements = null;
	}

	get isAttached() {
		return this.#elements !== null;
	}

	registerItem(
		id: string,
		element: HTMLElement,
		options: { anchorable: boolean; scrollAnchor: boolean },
	) {
		this.#items.set(id, { element, ...options });
		this.#queuePendingWork();
		return () => {
			if (this.#items.get(id)?.element === element) this.#items.delete(id);
		};
	}

	setResponding(responding: boolean) {
		// The final text and completion controls are already committed. Account
		// for their growth before switching off response following.
		if (this.#responding && !responding) this.#handleTranscriptResize();
		this.#responding = responding;
	}

	// Distance to restore on reopen; the spacer is transient and excluded.
	// Read from the last measured layout: on unmount the viewport may already
	// be out of the document and report zero. Null until the initial position
	// is applied, so a detach before then cannot overwrite the saved one.
	get restorableDistance() {
		if (this.#pendingRestore) return null;
		return Math.max(0, this.#lastDistance - this.#spacerHeight);
	}

	// `null` or a distance within the bottom threshold opens at the bottom,
	// following new output.
	requestRestore(distance: number | null) {
		this.#pendingRestore = { distance };
		this.#queuePendingWork();
	}

	requestResponsePlacement(messageId: string) {
		if (messageId === this.#placedMessageId) return;
		this.#pendingPlacementId = messageId;
		this.#queuePendingWork();
	}

	setComposerHeight(height: number) {
		const viewport = this.#elements?.viewport;
		const clearance = height > 0 ? height + COMPOSER_CLEARANCE_PX : 0;
		if (!viewport || Math.abs(clearance - this.#composerClearance) < 1) return;
		const wasAtBottom = this.#distance() <= LAYOUT_EPSILON_PX;
		this.#composerClearance = clearance;
		viewport.style.setProperty(
			CHAT_THREAD_COMPOSER_CLEARANCE_VAR,
			`${clearance}px`,
		);
		this.#reconcileViewport(wasAtBottom);
	}

	// Runs after the current commit, before paint, once the needed items exist.
	#queuePendingWork() {
		if (this.#pendingWorkQueued) return;
		this.#pendingWorkQueued = true;
		queueMicrotask(() => {
			this.#pendingWorkQueued = false;
			this.#runPendingWork();
		});
	}

	#runPendingWork() {
		if (!this.#elements || this.#items.size === 0) return;
		const restore = this.#pendingRestore;
		if (restore) {
			this.#pendingRestore = null;
			const { distance } = restore;
			const atBottom =
				distance === null || distance <= CHAT_THREAD_AT_BOTTOM_PX;
			this.#following = atBottom;
			this.#settleDistance = atBottom ? 0 : distance;
			this.#transcriptHeight = this.#elements.transcript.offsetHeight;
			this.#setScrollTop(this.#maxScrollTop() - this.#settleDistance);
			this.#afterLayoutChange();
		}
		const placementId = this.#pendingPlacementId;
		if (placementId && this.#items.has(placementId)) {
			this.#pendingPlacementId = null;
			this.#placedMessageId = placementId;
			this.#placeResponseSpacer();
		}
	}

	#placeResponseSpacer() {
		const elements = this.#elements;
		if (!elements) return;
		this.#cancelRunningAnimation();
		this.#following = false;
		// The new message is already laid out; only later growth is the reply.
		this.#transcriptHeight = elements.transcript.offsetHeight;
		this.#setSpacerHeight(this.#maxSpacerHeight());
		this.#animateTo(
			() => this.#maxScrollTop() - PLACED_DISTANCE_PX,
			PLACE_DURATION_MS,
			easeSpring,
		);
	}

	// A failed send has no reply to make room for.
	releaseResponseRoom() {
		if (!this.#elements || this.#spacerHeight === 0) return;
		this.#cancelRunningAnimation();
		this.#setSpacerHeight(0);
		this.#afterLayoutChange();
	}

	scrollToBottom() {
		if (!this.#elements) return;
		this.#cancelRunningAnimation();
		this.#setSpacerHeight(0);
		this.#following = true;
		if (
			this.#distance() <= CHAT_THREAD_AT_BOTTOM_PX ||
			this.#environment.prefersReducedMotion()
		) {
			this.#setScrollTop(this.#maxScrollTop());
			this.#afterLayoutChange();
			return;
		}
		this.#animateTo(
			() => this.#maxScrollTop(),
			JUMP_DURATION_MS,
			easeOutCubic,
			{
				snapWithinPx: CHAT_THREAD_AT_BOTTOM_PX,
			},
		);
	}

	scrollToMessage(
		id: string,
		{
			align = "start",
			behavior = "auto",
			scrollMargin = 0,
		}: ChatThreadScrollToMessageOptions = {},
	) {
		const viewport = this.#elements?.viewport;
		const item = this.#items.get(id);
		if (!viewport || !item?.element.isConnected) return false;
		this.#cancelRunningAnimation();
		this.#following = false;
		const top = this.#contentOffset(item.element);
		const height = item.element.offsetHeight;
		const viewportHeight = viewport.clientHeight;
		const startTop = top - scrollMargin;
		const endTop = top + height - viewportHeight + scrollMargin;
		const target =
			align === "start"
				? startTop
				: align === "center"
					? top - (viewportHeight - height) / 2
					: align === "end"
						? endTop
						: viewport.scrollTop > startTop
							? startTop
							: viewport.scrollTop < endTop
								? endTop
								: viewport.scrollTop;
		const clamped = Math.min(Math.max(0, target), this.#maxScrollTop());
		if (behavior === "smooth" && !this.#environment.prefersReducedMotion()) {
			this.#animateTo(() => clamped, JUMP_DURATION_MS, easeOutCubic);
		} else {
			this.#setScrollTop(clamped);
			this.#afterLayoutChange();
		}
		return true;
	}

	#distance() {
		const viewport = this.#elements?.viewport;
		return viewport
			? viewport.scrollHeight - viewport.clientHeight - viewport.scrollTop
			: 0;
	}

	#maxScrollTop() {
		const viewport = this.#elements?.viewport;
		return viewport ? viewport.scrollHeight - viewport.clientHeight : 0;
	}

	#maxSpacerHeight() {
		const viewport = this.#elements?.viewport;
		if (!viewport) return 0;
		const available = viewport.clientHeight - this.#composerClearance;
		return Math.max(
			0,
			Math.min(
				available * RESPONSE_SPACER_VIEWPORT_RATIO,
				available - RESPONSE_SPACER_MIN_CLEARANCE_PX,
			),
		);
	}

	#contentOffset(element: HTMLElement) {
		const viewport = this.#elements?.viewport;
		if (!viewport) return 0;
		return (
			element.getBoundingClientRect().top -
			viewport.getBoundingClientRect().top +
			viewport.scrollTop
		);
	}

	#setScrollTop(top: number) {
		const viewport = this.#elements?.viewport;
		if (!viewport) return;
		viewport.scrollTop = top;
		this.#lastScrollTop = viewport.scrollTop;
	}

	#setSpacerHeight(height: number) {
		const spacer = this.#elements?.spacer;
		const next = Math.max(0, Math.round(height));
		if (!spacer || next === this.#spacerHeight) return;
		this.#spacerHeight = next;
		spacer.style.height = `${next}px`;
	}

	#setIntent(direction: ScrollIntent["direction"]) {
		this.#cancelRunningAnimation();
		this.#settleDistance = null;
		this.#intent = {
			direction,
			expiresAt: performance.now() + SCROLL_INTENT_MS,
		};
	}

	#activeIntent() {
		if (this.#intent && this.#intent.expiresAt < performance.now()) {
			this.#intent = null;
		}
		return this.#intent;
	}

	#handleWheel(event: WheelEvent) {
		if (event.ctrlKey || event.shiftKey) return;
		if (Math.abs(event.deltaX) > Math.abs(event.deltaY)) return;
		if (event.deltaY === 0) return;
		this.#setIntent(event.deltaY < 0 ? "away-from-bottom" : "toward-bottom");
	}

	#handleTouchMove(event: TouchEvent) {
		const startY = this.#touchStartY;
		const touch = event.touches[0];
		if (startY === null || event.touches.length !== 1 || !touch) return;
		const deltaY = touch.clientY - startY;
		if (Math.abs(deltaY) <= TOUCH_INTENT_PX) return;
		// Dragging the finger down scrolls the content toward the start.
		this.#setIntent(deltaY > 0 ? "away-from-bottom" : "toward-bottom");
	}

	#handleKeyDown(event: KeyboardEvent) {
		if (event.defaultPrevented || event.metaKey || event.ctrlKey) return;
		if (isEditableTarget(event.target)) return;
		if (event.key === " ") {
			if (event.target instanceof HTMLButtonElement) return;
			this.#setIntent(event.shiftKey ? "away-from-bottom" : "toward-bottom");
			return;
		}
		if (AWAY_KEYS.has(event.key)) this.#setIntent("away-from-bottom");
		else if (TOWARD_KEYS.has(event.key)) this.#setIntent("toward-bottom");
	}

	#handleScroll() {
		const viewport = this.#elements?.viewport;
		if (!viewport) return;
		const scrollTop = viewport.scrollTop;
		const delta = scrollTop - this.#lastScrollTop;
		this.#lastScrollTop = scrollTop;
		const intent = this.#activeIntent();
		if (intent && delta !== 0) {
			intent.expiresAt = performance.now() + SCROLL_INTENT_MS;
			const distance = this.#distance();
			this.#following = delta > 0 && distance <= CHAT_THREAD_AT_BOTTOM_PX;
			if (distance <= LAYOUT_EPSILON_PX && this.#spacerHeight > 0) {
				this.#setSpacerHeight(0);
				this.#setScrollTop(this.#maxScrollTop());
			}
			// Reading back up gives the unused response room back.
			if (delta < 0 && this.#spacerHeight > 0) {
				this.#setSpacerHeight(this.#spacerHeight + delta);
			}
		}
		this.#afterLayoutChange();
	}

	#handleTranscriptResize() {
		const elements = this.#elements;
		if (!elements) return;
		const height = elements.transcript.offsetHeight;
		const growth = height - this.#transcriptHeight;
		this.#transcriptHeight = height;
		if (Math.abs(growth) < LAYOUT_EPSILON_PX) return;
		if (this.#settleDistance !== null) {
			this.#setScrollTop(this.#maxScrollTop() - this.#settleDistance);
			this.#afterLayoutChange();
			return;
		}
		const wasAtBottom = this.#lastDistance <= CHAT_THREAD_AT_BOTTOM_PX;

		// Growth above the first visible row moves it within the content; the
		// viewport moves by the same amount so the reader's view stays still.
		const growthAbove = this.#anchorContentShift();
		const growthBelow = growth - growthAbove;
		// The reply grows into the response room and gives it back when it
		// shrinks (a status row swapping or a marker leaving), so the total
		// height below the reader is unchanged and the browser never clamps.
		if (this.#spacerHeight > 0 && growthBelow !== 0) {
			this.#setSpacerHeight(this.#spacerHeight - growthBelow);
		}
		// Layout may already have clamped the position; restore it from the
		// last position the engine or reader set.
		this.#setScrollTop(this.#lastScrollTop + growthAbove);
		if (this.#following && this.#responding && wasAtBottom) {
			this.#setScrollTop(this.#maxScrollTop());
		}
		this.#afterLayoutChange();
	}

	#handleViewportResize() {
		this.#reconcileViewport(this.#lastDistance <= LAYOUT_EPSILON_PX);
	}

	#reconcileViewport(wasAtBottom: boolean) {
		if (this.#spacerHeight > 0) {
			this.#setSpacerHeight(
				Math.min(this.#spacerHeight, this.#maxSpacerHeight()),
			);
		}
		if (wasAtBottom) this.#setScrollTop(this.#maxScrollTop());
		this.#afterLayoutChange();
	}

	// How far the first visible row moved within the content since capture.
	#anchorContentShift() {
		const anchor = this.#anchor;
		if (!anchor?.element.isConnected) return 0;
		const shift = this.#contentOffset(anchor.element) - anchor.contentTop;
		return Math.abs(shift) < LAYOUT_EPSILON_PX ? 0 : shift;
	}

	#captureAnchor() {
		const viewport = this.#elements?.viewport;
		this.#anchor = null;
		if (!viewport) return;
		const viewportTop = viewport.getBoundingClientRect().top;
		let anchorTop = Number.POSITIVE_INFINITY;
		for (const item of this.#items.values()) {
			if (!item.anchorable || !item.element.isConnected) continue;
			const rect = item.element.getBoundingClientRect();
			if (rect.bottom > viewportTop && rect.top < anchorTop) {
				anchorTop = rect.top;
				this.#anchor = {
					element: item.element,
					contentTop: rect.top - viewportTop + viewport.scrollTop,
				};
			}
		}
	}

	#afterLayoutChange() {
		const elements = this.#elements;
		if (!elements) return;
		// The spacer is only room for an answer; drop it once the reader has left
		// it fully below the fold. A running scroll (placement moving toward the
		// spacer) is not the reader leaving it.
		if (
			this.#spacerHeight > 0 &&
			this.#cancelAnimation === null &&
			elements.spacer.getBoundingClientRect().top -
				elements.viewport.getBoundingClientRect().top >
				elements.viewport.clientHeight -
					this.#composerClearance +
					LAYOUT_EPSILON_PX
		) {
			this.#setSpacerHeight(0);
		}
		this.#lastDistance = this.#distance();
		this.#captureAnchor();
		this.#scheduleSync();
	}

	#scheduleSync() {
		if (this.#syncFrame !== null) return;
		this.#syncFrame = requestAnimationFrame(() => {
			this.#syncFrame = null;
			this.#sync();
		});
	}

	#sync() {
		const viewport = this.#elements?.viewport;
		if (!viewport) return;
		const distance = this.#distance();
		const jumpThreshold =
			this.#spacerHeight > 0
				? this.#spacerHeight + CHAT_THREAD_AT_BOTTOM_PX
				: CHAT_THREAD_AT_BOTTOM_PX;
		this.state.set({
			nearStart: viewport.scrollTop <= HISTORY_START_THRESHOLD_PX,
			showJumpButton: distance > jumpThreshold,
		});
		if (this.visibility.hasListeners()) this.#syncVisibility(viewport);
	}

	#syncVisibility(viewport: HTMLElement) {
		const viewportRect = viewport.getBoundingClientRect();
		const activeLine =
			viewportRect.top + viewport.clientHeight * ACTIVE_ANCHOR_VIEWPORT_RATIO;
		let currentAnchorId: string | null = null;
		let currentAnchorTop = Number.NEGATIVE_INFINITY;
		const visibleMessageIds: string[] = [];
		for (const [id, item] of this.#items) {
			if (!item.element.isConnected) continue;
			const rect = item.element.getBoundingClientRect();
			if (rect.bottom > viewportRect.top && rect.top < viewportRect.bottom) {
				visibleMessageIds.push(id);
			}
			if (
				item.scrollAnchor &&
				rect.top <= activeLine &&
				rect.top > currentAnchorTop
			) {
				currentAnchorId = id;
				currentAnchorTop = rect.top;
			}
		}
		this.visibility.set({ currentAnchorId, visibleMessageIds });
	}

	#animateTo(
		getTarget: () => number,
		durationMs: number,
		ease: (progress: number) => number,
		{ snapWithinPx }: { snapWithinPx?: number } = {},
	) {
		const viewport = this.#elements?.viewport;
		if (!viewport) return;
		this.#cancelRunningAnimation();
		if (this.#environment.prefersReducedMotion()) {
			this.#setScrollTop(getTarget());
			this.#afterLayoutChange();
			return;
		}
		const startTop = viewport.scrollTop;
		// Time from the first frame's own timestamp: frame timestamps and
		// performance.now() are not guaranteed to share an origin.
		let startedAt: number | null = null;
		let frame = 0;
		const step = (now: number) => {
			startedAt ??= now;
			const progress = Math.min(1, (now - startedAt) / durationMs);
			const target = getTarget();
			const top = startTop + (target - startTop) * ease(progress);
			const done =
				progress >= 1 ||
				(snapWithinPx !== undefined && Math.abs(target - top) <= snapWithinPx);
			this.#setScrollTop(done ? target : top);
			this.#afterLayoutChange();
			if (done) {
				this.#cancelAnimation = null;
				return;
			}
			frame = requestAnimationFrame(step);
		};
		frame = requestAnimationFrame(step);
		this.#cancelAnimation = () => cancelAnimationFrame(frame);
	}

	#cancelRunningAnimation() {
		this.#settleDistance = null;
		this.#cancelAnimation?.();
		this.#cancelAnimation = null;
	}
}
