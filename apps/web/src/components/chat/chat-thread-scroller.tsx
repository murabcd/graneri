import { Button } from "@workspace/ui/components/button";
import { cn } from "cn";
import { ArrowDownIcon } from "lucide-react";
import * as React from "react";
import {
	CHAT_THREAD_COMPOSER_CLEARANCE_VAR,
	ChatThreadScroll,
	type ChatThreadScrollToMessageOptions,
} from "@/lib/chat-thread-scroll";

type ChatThreadElementName = "viewport" | "transcript" | "spacer";

type ChatThreadScrollContextValue = {
	engine: ChatThreadScroll;
	isResponding: boolean;
	setElement: (
		name: ChatThreadElementName,
		element: HTMLElement | null,
	) => void;
};

const ChatThreadScrollContext =
	React.createContext<ChatThreadScrollContextValue | null>(null);

const useChatThreadScrollContext = () => {
	const context = React.useContext(ChatThreadScrollContext);
	if (!context) {
		throw new Error(
			"Chat thread scroll parts must be inside ChatThreadScroller.",
		);
	}
	return context;
};

// Reading positions survive leaving and reopening a chat within the session.
const savedDistances = new Map<string, number>();

export function ChatThreadScroller({
	children,
	hasError,
	isResponding,
	sentMessageId,
	threadKey,
}: {
	children: React.ReactNode;
	// A failed request releases the room reserved for its reply.
	hasError: boolean;
	isResponding: boolean;
	// The most recent message this session sent; its turn gets response room.
	sentMessageId: string | null;
	threadKey?: string;
}) {
	const [engine] = React.useState(() => new ChatThreadScroll());
	const elementsRef = React.useRef<
		Partial<Record<ChatThreadElementName, HTMLElement>>
	>({});
	// Elements arrive through ref callbacks during commit, before layout effects,
	// so the engine attaches and restores before the first paint.
	const setElement = React.useCallback(
		(name: ChatThreadElementName, element: HTMLElement | null) => {
			const elements = elementsRef.current;
			if ((elements[name] ?? null) === element) return;
			const key = threadKey;
			if (engine.isAttached) {
				const distance = engine.restorableDistance;
				if (key !== undefined && distance !== null) {
					savedDistances.set(key, distance);
				}
				engine.detach();
			}
			if (element) elements[name] = element;
			else delete elements[name];
			const { viewport, transcript, spacer } = elements;
			if (!viewport || !transcript || !spacer) return;
			engine.attach({ viewport, transcript, spacer });
			engine.requestRestore(
				key === undefined ? null : (savedDistances.get(key) ?? null),
			);
		},
		[engine, threadKey],
	);

	React.useLayoutEffect(() => {
		engine.setResponding(isResponding);
	}, [engine, isResponding]);

	React.useLayoutEffect(() => {
		if (hasError) engine.releaseResponseRoom();
	}, [engine, hasError]);

	// Only sends made while this thread is open get response room; a message
	// sent before (re)mounting is history.
	const mountedSentMessageIdRef = React.useRef(sentMessageId);
	React.useLayoutEffect(() => {
		if (sentMessageId && sentMessageId !== mountedSentMessageIdRef.current) {
			engine.requestResponsePlacement(sentMessageId);
		}
	}, [engine, sentMessageId]);

	const value = React.useMemo(
		() => ({ engine, isResponding, setElement }),
		[engine, isResponding, setElement],
	);
	return (
		<ChatThreadScrollContext.Provider value={value}>
			{children}
		</ChatThreadScrollContext.Provider>
	);
}

const useElementRef = (name: ChatThreadElementName) => {
	const { setElement } = useChatThreadScrollContext();
	return React.useCallback(
		(element: HTMLElement | null) => setElement(name, element),
		[name, setElement],
	);
};

export function ChatThreadViewport({
	className,
	...props
}: React.ComponentProps<"div">) {
	const ref = useElementRef("viewport");
	return (
		<div
			data-slot="chat-thread-viewport"
			className={cn(
				"size-full min-h-0 min-w-0 overflow-y-auto overscroll-y-contain scrollbar-thin scrollbar-gutter-stable [overflow-anchor:none]",
				className,
			)}
			{...props}
			ref={ref}
		/>
	);
}

export function ChatThreadTranscript(props: React.ComponentProps<"div">) {
	const ref = useElementRef("transcript");
	return <div data-slot="chat-thread-transcript" {...props} ref={ref} />;
}

// Room below the transcript for a reply that is about to stream in.
export function ChatThreadSpacer() {
	const ref = useElementRef("spacer");
	return (
		<div
			ref={ref}
			aria-hidden="true"
			data-slot="chat-thread-spacer"
			className="pointer-events-none shrink-0"
			style={{ height: 0 }}
		/>
	);
}

// Room under the transcript for the overlaid composer's measured height.
export function ChatThreadComposerClearance() {
	return (
		<div
			aria-hidden="true"
			className="shrink-0"
			style={{ height: `var(${CHAT_THREAD_COMPOSER_CLEARANCE_VAR}, 0px)` }}
		/>
	);
}

// Wraps an overlaid composer so the transcript keeps clear of its height.
export function ChatThreadComposerFrame(props: React.ComponentProps<"div">) {
	const { engine } = useChatThreadScrollContext();
	const ref = React.useCallback(
		(element: HTMLDivElement | null) => {
			if (!element) return;
			const observer = new ResizeObserver(() =>
				engine.setComposerHeight(element.offsetHeight),
			);
			observer.observe(element);
			engine.setComposerHeight(element.offsetHeight);
			return () => {
				observer.disconnect();
				engine.setComposerHeight(0);
			};
		},
		[engine],
	);
	return <div {...props} ref={ref} />;
}

export function ChatThreadItem({
	anchorable = true,
	messageId,
	scrollAnchor = false,
	...props
}: React.ComponentProps<"div"> & {
	// Anchorable items keep their place on screen when content above changes.
	anchorable?: boolean;
	messageId: string;
	// Scroll anchors are user turns, used for the active-turn indicator.
	scrollAnchor?: boolean;
}) {
	const { engine } = useChatThreadScrollContext();
	const ref = React.useCallback(
		(element: HTMLDivElement | null) =>
			element
				? engine.registerItem(messageId, element, { anchorable, scrollAnchor })
				: undefined,
		[anchorable, engine, messageId, scrollAnchor],
	);
	return (
		<div
			data-slot="chat-thread-item"
			data-message-id={messageId}
			data-scroll-anchor={scrollAnchor ? "true" : "false"}
			{...props}
			ref={ref}
		/>
	);
}

export function ChatThreadJumpButton({
	className,
	...props
}: Omit<React.ComponentProps<typeof Button>, "onClick" | "children">) {
	const { engine, isResponding } = useChatThreadScrollContext();
	const { showJumpButton } = React.useSyncExternalStore(
		engine.state.subscribe,
		engine.state.get,
		engine.state.get,
	);
	return (
		<Button
			type="button"
			variant="floating"
			size="icon-sm"
			aria-label="Scroll to latest messages"
			data-active={showJumpButton}
			tabIndex={showJumpButton ? undefined : -1}
			aria-hidden={!showJumpButton}
			className={cn(
				"absolute inset-s-1/2 size-8 -translate-x-1/2 rounded-full transition-opacity duration-200 data-[active=false]:pointer-events-none data-[active=false]:opacity-0 rtl:translate-x-1/2",
				className,
			)}
			onClick={() => engine.scrollToBottom()}
			{...props}
		>
			{isResponding ? (
				<span aria-hidden="true" className="flex items-center gap-0.5">
					{[0, 150, 300].map((delay) => (
						<span
							key={delay}
							className="size-1 animate-pulse rounded-full bg-current motion-reduce:animate-none"
							style={{ animationDelay: `${delay}ms` }}
						/>
					))}
				</span>
			) : (
				<ArrowDownIcon />
			)}
		</Button>
	);
}

export function useChatThreadScroller() {
	const { engine } = useChatThreadScrollContext();
	return React.useMemo(
		() => ({
			scrollToBottom: () => engine.scrollToBottom(),
			scrollToMessage: (
				messageId: string,
				options?: ChatThreadScrollToMessageOptions,
			) => engine.scrollToMessage(messageId, options),
		}),
		[engine],
	);
}

export function useChatThreadVisibility() {
	const { engine } = useChatThreadScrollContext();
	return React.useSyncExternalStore(
		engine.visibility.subscribe,
		engine.visibility.get,
		engine.visibility.get,
	);
}

// True within the history loading distance of the transcript's start.
export function useChatThreadNearStart() {
	const { engine } = useChatThreadScrollContext();
	return React.useSyncExternalStore(
		engine.state.subscribe,
		() => engine.state.get().nearStart,
		() => engine.state.get().nearStart,
	);
}
