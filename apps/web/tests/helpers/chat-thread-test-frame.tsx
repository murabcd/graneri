import type * as React from "react";
import {
	ChatThreadScroller,
	ChatThreadSpacer,
	ChatThreadTranscript,
	ChatThreadViewport,
} from "../../src/components/chat/chat-thread-scroller";

export function ChatThreadTestFrame({
	children,
	isResponding = false,
	sentMessageId = null,
}: {
	children: React.ReactNode;
	isResponding?: boolean;
	sentMessageId?: string | null;
}) {
	return (
		<ChatThreadScroller
			hasError={false}
			isResponding={isResponding}
			sentMessageId={sentMessageId}
		>
			<ChatThreadViewport>
				<ChatThreadTranscript>{children}</ChatThreadTranscript>
				<ChatThreadSpacer />
			</ChatThreadViewport>
		</ChatThreadScroller>
	);
}
