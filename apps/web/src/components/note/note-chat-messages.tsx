import type { UIMessage } from "ai";
import { cn } from "cn";
import { Plus } from "lucide-react";
import * as React from "react";
import { toast } from "sonner";
import {
	ChatThreadJumpButton,
	ChatThreadScroller,
	ChatThreadSpacer,
	ChatThreadTranscript,
	ChatThreadViewport,
} from "@/components/chat/chat-thread-scroller";
import {
	AssistantMessageActions,
	MessageActionButton,
	UserMessageActions,
} from "@/components/chat/message-actions";
import {
	type ChatCompactionActivity,
	type ChatHistoryMarkerState,
	type ChatMessageActionContext,
	ChatMessageListContent,
} from "@/components/chat/message-list";
import type { ChatReconnectState } from "@/hooks/use-chat-reply-delivery";
import { NOTE_POPOVER_SCROLLER_BUTTON_CLASS } from "./note-popover-scroll";

type NoteChatHistoryPagination =
	| { status: "complete" }
	| {
			status: "available" | "loading";
			onLoad: () => void;
	  };

const COMPLETE_CHAT_HISTORY: NoteChatHistoryPagination = {
	status: "complete",
};

export type NoteChatMessagesProps = {
	chatError: Error | undefined;
	chatId: string | null;
	chatMessages: UIMessage[];
	compactionActivity?: ChatCompactionActivity | null;
	disableAddToNote: boolean;
	disablePadding: boolean;
	historyPagination?: NoteChatHistoryPagination;
	historyMarkerState?: ChatHistoryMarkerState;
	isChatLoading: boolean;
	latestSentMessageId: string | null;
	onAddMessageToNote?: (text: string) => Promise<void> | void;
	onDeleteMessage?: (messageId: string) => void;
	onEditMessage?: (message: UIMessage) => void;
	onForkMessage?: (messageId: string) => void;
	onRegenerateMessage?: (messageId: string) => void;
	onRetry?: () => Promise<void>;
	streamingMessageIds?: ReadonlySet<string>;
	reconnectState?: ChatReconnectState;
};

export default function NoteChatMessages({
	chatError,
	chatId,
	chatMessages,
	compactionActivity,
	disableAddToNote,
	disablePadding,
	historyPagination = COMPLETE_CHAT_HISTORY,
	historyMarkerState,
	isChatLoading,
	latestSentMessageId,
	onAddMessageToNote,
	onDeleteMessage,
	onEditMessage,
	onForkMessage,
	onRegenerateMessage,
	onRetry,
	streamingMessageIds,
	reconnectState,
}: NoteChatMessagesProps) {
	const hasEarlierMessages = historyPagination.status !== "complete";
	const isLoadingEarlierMessages = historyPagination.status === "loading";
	const onLoadEarlierMessages =
		historyPagination.status === "complete"
			? undefined
			: historyPagination.onLoad;
	const getTurnClassName = React.useCallback(() => "flex flex-col gap-3", []);
	const renderAssistantActions = React.useCallback(
		({
			isStreamingAssistantMessage,
			message,
			text,
			timestamp,
		}: ChatMessageActionContext) => (
			<AssistantMessageActions
				isStreaming={isStreamingAssistantMessage}
				messageId={message.id}
				onForkMessage={onForkMessage}
				onRegenerateMessage={onRegenerateMessage}
				text={text}
				timestamp={timestamp}
				additionalAction={
					<NoteAddToNoteButton
						disabled={disableAddToNote}
						onAddMessageToNote={onAddMessageToNote}
						text={text}
					/>
				}
			/>
		),
		[disableAddToNote, onAddMessageToNote, onForkMessage, onRegenerateMessage],
	);
	const renderUserActions = React.useCallback(
		({ message, text, timestamp }: ChatMessageActionContext) => (
			<UserMessageActions
				copyText={text || undefined}
				onDeleteMessage={
					onDeleteMessage ? () => onDeleteMessage(message.id) : undefined
				}
				onEditMessage={onEditMessage ? () => onEditMessage(message) : undefined}
				timestamp={timestamp}
			/>
		),
		[onDeleteMessage, onEditMessage],
	);

	return (
		<ChatThreadScroller
			key={chatId ?? undefined}
			hasError={Boolean(chatError)}
			isResponding={isChatLoading}
			sentMessageId={latestSentMessageId}
			threadKey={chatId ?? undefined}
		>
			<div className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
				<ChatThreadViewport
					className={cn("pr-4 pb-2", disablePadding && "px-2")}
				>
					<ChatThreadTranscript>
						<ChatMessageListContent
							compactionActivity={compactionActivity}
							error={chatError}
							hasEarlierMessages={hasEarlierMessages}
							historyMarkerState={historyMarkerState}
							isLoading={isChatLoading}
							isLoadingEarlierMessages={isLoadingEarlierMessages}
							messages={chatMessages}
							onLoadEarlierMessages={onLoadEarlierMessages}
							turnClassName={getTurnClassName}
							renderAssistantActions={renderAssistantActions}
							renderUserActions={renderUserActions}
							streamingMessageIds={streamingMessageIds}
							reconnectState={reconnectState}
							onRetry={onRetry}
						/>
					</ChatThreadTranscript>
					<ChatThreadSpacer />
				</ChatThreadViewport>
				{chatMessages.length > 0 ? (
					<ChatThreadJumpButton
						className={NOTE_POPOVER_SCROLLER_BUTTON_CLASS}
					/>
				) : null}
			</div>
		</ChatThreadScroller>
	);
}

function NoteAddToNoteButton({
	disabled,
	onAddMessageToNote,
	text,
}: {
	disabled: boolean;
	onAddMessageToNote?: (text: string) => Promise<void> | void;
	text: string;
}) {
	return (
		<MessageActionButton
			disabled={disabled || !onAddMessageToNote}
			label="Add to note"
			onClick={() => {
				if (!onAddMessageToNote) {
					return;
				}

				void Promise.resolve(onAddMessageToNote(text)).catch(() =>
					toast.error("Failed to add"),
				);
			}}
		>
			<Plus className="size-3.5" />
		</MessageActionButton>
	);
}
