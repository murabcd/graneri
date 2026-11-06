import type { UIMessage } from "ai";
import type { TrustedStoredUiMessageInput } from "./ui-message-codec.mjs";

type LocalFolderToolMessage = {
	id: string;
	role: string;
	parts: unknown[];
};

export declare const LOCAL_FOLDER_TOOL_NAMES: readonly string[];

export declare const isLocalFolderToolName: (toolName: string) => boolean;

export declare const hasPendingLocalFolderToolCalls: (
	message: Pick<LocalFolderToolMessage, "role" | "parts">,
) => boolean;

export declare const isLocalFolderToolContinuationMessage: (
	message: LocalFolderToolMessage | null | undefined,
) => boolean;

export declare const createCanonicalLocalFolderToolContinuation: (args: {
	completedMessages?: readonly TrustedStoredUiMessageInput[];
	message: LocalFolderToolMessage;
	storedMessage:
		| {
				id: string;
				role: "user" | "assistant";
				partsJson: string;
				metadataJson?: string;
		  }
		| null
		| undefined;
}) => UIMessage;
