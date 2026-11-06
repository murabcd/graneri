import type { FileUIPart } from "ai";

export type QueuedChatFile = FileUIPart & {
	filename: string;
	providerMetadata: { graneri: { storageId: string; sizeBytes: number } };
};
export declare const parseQueuedChatFiles: (value: unknown) => QueuedChatFile[];
export declare const parseQueuedChatFilesJson: (
	json: string,
) => QueuedChatFile[];

export declare const hasQueuedChatMessageContent: (message: {
	files: readonly unknown[];
	text: string;
}) => boolean;

export declare const toQueuedChatMessageParts: (message: {
	files: QueuedChatFile[];
	text: string;
}) => Array<{ type: "text"; text: string } | QueuedChatFile>;

export declare const MAX_QUEUED_CHAT_FILES: 20;
